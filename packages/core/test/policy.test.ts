import {
  Access,
  AgentId,
  AgentScope,
  DocumentId,
  Principal,
  Role,
  UserId,
  WorkspaceId,
} from "@prddd/contract/hosted";
import { describe, expect, it } from "@effect/vitest";
import { Array, Match, Option, Order, Predicate, Record, Schema, Struct } from "effect";

import { Action, Facts, decide, denialOf, type Level } from "../src/policy.ts";

// The policy's properties (spec.hosted-launch.policy) run over facts generated from the contract's
// schemas. Generated IDs almost never meet, so a situation lines some of them up: the person's role in
// the document's workspace, their grant on it, whether an agent's scope reaches it and whether the
// thread is the principal's own. Each property then asks about every action.

type FactsDocument = NonNullable<Facts["document"]>;

const Situation = Schema.Struct({
  /** When the principal is an agent: whether its record reaches the document, and if not, why. */
  agent: Schema.Literals(["active", "revoked", "unscoped", "elsewhere"]),
  /** What an agent being created would be given. */
  agentActions: AgentScope.fields.actions,
  agentId: AgentId,
  /** The agent's scope, before it is made to name the document. */
  agentScope: AgentScope,
  /** The agent's workspace when it is elsewhere. */
  agentWorkspace: WorkspaceId,
  /** The document the request names. */
  document: Facts.fields.document.members[0],
  /** The principal, the workspace, if the request names one, and memberships and grants elsewhere. */
  facts: Facts,
  /** The person's grant on the document, if any. */
  grant: Schema.NullOr(Access),
  /** Whose role a change of members touches. */
  members: Schema.Struct({ from: Schema.NullOr(Role), to: Schema.NullOr(Role) }),
  /** A grant to raise `grant` to, when it is higher. */
  raised: Access,
  /** The person's role in the document's workspace, if any. */
  role: Schema.NullOr(Role),
  /** Whether there is a thread, and whether the principal started it or `threadAuthor` did. */
  thread: Schema.Literals(["none", "started", "another"]),
  threadAuthor: Principal,
  /** The person an agent acts for. */
  userId: UserId,
});
type Situation = typeof Situation.Type;

/** More runs for a property that holds only when several generated facts line up. */
const MANY = { arbitrary: { runs: 400 } };

const levels: ReadonlyArray<Level> = ["none", "read", "comment", "edit", "manage"];
const byLevel = Order.mapInput(Order.Number, (level: Level) =>
  Option.getOrElse(
    Array.findFirstIndex(levels, (each) => each === level),
    () => 0,
  ),
);
const atMost = (have: Level, most: Level) => Order.isLessThanOrEqualTo(byLevel)(have, most);

/** Sets a key of a record, or removes it for `null`. */
const placed = <K extends string, A>(
  record: Record.ReadonlyRecord<K, A>,
  key: K,
  value: A | null,
) => (Predicate.isNull(value) ? Record.remove(record, key) : Record.set(record, key, value));

const ANONYMOUS: Principal = { kind: "anonymous" };

const agentOf = (situation: Situation): Principal => ({
  agentId: situation.agentId,
  for: situation.userId,
  kind: "agent",
});

/** The situation's facts lined up, for `principal`: the generated one by default. */
const factsOf = (situation: Situation, principal: Principal = situation.facts.principal): Facts => {
  const { document, facts } = situation;
  return {
    agent:
      principal.kind === "agent"
        ? {
            revoked: situation.agent === "revoked",
            scope:
              situation.agent === "unscoped"
                ? situation.agentScope
                : Struct.evolve(situation.agentScope, {
                    documents: (documents) => Array.prepend(documents, document.id),
                  }),
            workspaceId:
              situation.agent === "elsewhere" ? situation.agentWorkspace : document.workspaceId,
          }
        : facts.agent,
    document,
    grants: placed(facts.grants, document.id, situation.grant),
    memberships: placed(facts.memberships, document.workspaceId, situation.role),
    principal,
    thread: Match.value(situation.thread).pipe(
      Match.when("none", () => null),
      Match.when("started", () => ({ rootAuthor: principal })),
      Match.when("another", () => ({ rootAuthor: situation.threadAuthor })),
      Match.exhaustive,
    ),
    workspace: Option.getOrNull(
      Option.map(Option.fromNullOr(facts.workspace), (workspace) =>
        Struct.evolve(workspace, { id: () => document.workspaceId }),
      ),
    ),
  };
};

/** The facts with their document changed, if they have one. */
const withDocument = (facts: Facts, change: (document: FactsDocument) => FactsDocument): Facts =>
  Struct.evolve(facts, {
    document: (document) => Option.getOrNull(Option.map(Option.fromNullOr(document), change)),
  });

const madePrivate = (facts: Facts) =>
  withDocument(facts, (document) =>
    Struct.evolve(document, { visibility: () => "private" as const }),
  );

const SIMPLE = [
  "document.read",
  "document.history",
  "document.export",
  "document.comment",
  "thread.resolve",
  "document.edit",
  "document.manage",
  "plan.write",
  "progress.write",
  "gate.approve",
  "workspace.read",
  "workspace.createDocument",
  "workspace.billing",
] as const;

/** One of each action, the two that carry more from the situation. */
const actionsOf = (situation: Situation): ReadonlyArray<Action> =>
  Array.appendAll(
    Array.map(SIMPLE, (_tag): Action => ({ _tag })),
    [
      { _tag: "workspace.manageMembers", from: situation.members.from, to: situation.members.to },
      { _tag: "agent.create", actions: situation.agentActions },
    ],
  );

/** The actions `decide` allows on these facts, by name. */
const allowedOf = (facts: Facts, situation: Situation): ReadonlyArray<Action["_tag"]> =>
  Array.map(
    Array.filter(actionsOf(situation), (action) => decide(facts, action).allowed),
    ({ _tag }) => _tag,
  );

const accessOf = (facts: Facts) => decide(facts, { _tag: "document.read" }).access;

/** What a denial's body says, as the Worker would send it. */
const bodyOf = (facts: Facts, action: Action) =>
  Option.map(denialOf(facts, action), ({ code, message }) => ({ code, message }));

describe("decide", () => {
  it.prop("is asked about every action", [Situation], ([situation]) => {
    expect(
      Array.sort(
        Array.map(actionsOf(situation), ({ _tag }) => _tag),
        Order.String,
      ),
    ).toEqual(Array.sort(Struct.keys(Action.cases), Order.String));
  });

  it.prop(
    "allows an anonymous principal nothing on a private document",
    [Situation],
    ([situation]) => {
      expect(allowedOf(madePrivate(factsOf(situation, ANONYMOUS)), situation)).toEqual([]);
    },
  );

  it.prop(
    "allows no action without a membership, a grant or the public floor",
    [Situation],
    ([situation]) => {
      const facts = Struct.evolve(madePrivate(factsOf(situation)), {
        grants: () => Record.empty<DocumentId, Access>(),
        memberships: () => Record.empty<WorkspaceId, Role>(),
      });
      expect(allowedOf(facts, situation)).toEqual([]);
    },
  );

  it.prop(
    "never lets an agent exceed its ceiling or the person it acts for",
    [Situation],
    ([situation]) => {
      const facts = factsOf(situation, agentOf(situation));
      const person = Struct.evolve(facts, {
        agent: () => null,
        principal: (): Principal => ({ kind: "user", userId: situation.userId }),
      });
      expect(Array.difference(allowedOf(facts, situation), allowedOf(person, situation))).toEqual(
        [],
      );
      expect(atMost(accessOf(facts), accessOf(person))).toBe(true);
      expect(
        atMost(
          accessOf(facts),
          Array.contains(situation.agentScope.actions, "comment") ? "comment" : "read",
        ),
      ).toBe(true);
    },
    MANY,
  );

  it.prop(
    "never allows an agent to edit, manage, approve a gate or act on a workspace",
    [Situation],
    ([situation]) => {
      expect(
        Array.intersection(allowedOf(factsOf(situation, agentOf(situation)), situation), [
          "agent.create",
          "document.edit",
          "document.manage",
          "gate.approve",
          "workspace.billing",
          "workspace.createDocument",
          "workspace.manageMembers",
          "workspace.read",
        ]),
      ).toEqual([]);
    },
    MANY,
  );

  it.prop(
    "never allows the anonymous principal a write or document.history",
    [Situation],
    ([situation]) => {
      expect(
        Array.difference(allowedOf(factsOf(situation, ANONYMOUS), situation), [
          "document.export",
          "document.read",
        ]),
      ).toEqual([]);
    },
  );

  it.prop(
    "never allows a guest workspace.read, nor gives it more than comment",
    [Situation],
    ([situation]) => {
      const guest = factsOf(Struct.evolve(situation, { role: () => null }), {
        kind: "user",
        userId: situation.userId,
      });
      expect(decide(guest, { _tag: "workspace.read" }).allowed).toBe(false);
      expect(atMost(accessOf(guest), "comment")).toBe(true);
    },
  );

  it.prop(
    "never takes away an allowed action when a grant is raised",
    [Situation],
    ([situation]) => {
      const raised = Struct.evolve(situation, {
        grant: (grant) =>
          Predicate.isNull(grant)
            ? situation.raised
            : Order.max<Access>(byLevel)(grant, situation.raised),
      });
      expect(
        Array.difference(
          allowedOf(factsOf(situation), situation),
          allowedOf(factsOf(raised), situation),
        ),
      ).toEqual([]);
    },
  );

  it.prop(
    "never widens what is allowed when a grant or a membership is removed",
    [Situation],
    ([situation]) => {
      const allowed = allowedOf(factsOf(situation), situation);
      const removed = [
        Struct.evolve(situation, { grant: () => null }),
        Struct.evolve(situation, { role: () => null }),
        Struct.evolve(situation, { grant: () => null, role: () => null }),
      ];
      Array.forEach(removed, (each) => {
        expect(Array.difference(allowedOf(factsOf(each), situation), allowed)).toEqual([]);
      });
    },
  );

  it.prop(
    "gives the anonymous principal document.read and document.export on a public document, and nothing else",
    [Situation],
    ([situation]) => {
      const anonymous = factsOf(situation, ANONYMOUS);
      const visible = (visibility: FactsDocument["visibility"]) =>
        allowedOf(
          withDocument(anonymous, (document) =>
            Struct.evolve(document, { visibility: () => visibility }),
          ),
          situation,
        );
      expect(visible("private")).toEqual([]);
      expect(visible("public")).toEqual(["document.read", "document.export"]);
    },
  );

  it.prop(
    "answers a person in another workspace as it answers one who does not exist",
    [Situation],
    ([situation]) => {
      const facts = factsOf(situation);
      const targets = Array.prepend(
        Option.toArray(
          Option.map(Option.fromNullOr(facts.agent), ({ workspaceId }) => workspaceId),
        ),
        situation.document.workspaceId,
      );
      const elsewhere = Struct.evolve(facts, {
        grants: (grants) => Record.filter(grants, (_, id) => id !== situation.document.id),
        memberships: (memberships) =>
          Record.filter(memberships, (_, id) => !Array.contains(targets, id)),
      });
      const nobody = Struct.evolve(facts, {
        grants: () => Record.empty<DocumentId, Access>(),
        memberships: () => Record.empty<WorkspaceId, Role>(),
      });
      Array.forEach(actionsOf(situation), (action) => {
        expect(decide(elsewhere, action)).toEqual(decide(nobody, action));
        expect(bodyOf(elsewhere, action)).toEqual(bodyOf(nobody, action));
      });
    },
  );

  it.prop(
    "allows an agent that is revoked, whose scope does not name the document or that sits in another workspace nothing",
    [Situation],
    ([situation]) => {
      const blocked = Struct.evolve(situation, {
        agent: (state) => (state === "active" ? "revoked" : state),
      });
      expect(allowedOf(factsOf(blocked, agentOf(situation)), situation)).toEqual([]);
    },
  );

  it.prop(
    "lets an agent that may comment resolve a thread exactly when it started it",
    [Situation],
    ([situation]) => {
      const facts = factsOf(situation, agentOf(situation));
      expect(decide(facts, { _tag: "thread.resolve" }).allowed).toBe(
        decide(facts, { _tag: "document.comment" }).allowed && situation.thread === "started",
      );
    },
    MANY,
  );
});

describe("denialOf", () => {
  it.prop("refuses exactly what decide denies", [Situation], ([situation]) => {
    const facts = factsOf(situation);
    Array.forEach(actionsOf(situation), (action) => {
      expect(Option.isNone(denialOf(facts, action))).toBe(decide(facts, action).allowed);
    });
  });

  it.prop(
    "answers about a document or workspace the principal cannot read as it answers about a missing one",
    [Situation],
    ([situation]) => {
      const facts = factsOf(situation);
      const hidden = [
        [{ _tag: "document.read" }, Struct.evolve(facts, { document: () => null })],
        [{ _tag: "workspace.read" }, Struct.evolve(facts, { workspace: () => null })],
      ] as const;
      Array.forEach(hidden, ([read, missing]) => {
        Array.forEach(decide(facts, read).allowed ? [] : actionsOf(situation), (action) => {
          expect(bodyOf(facts, action)).toEqual(bodyOf(missing, action));
        });
      });
    },
  );

  it.prop(
    "refuses a read with not-found, and a write on what the principal can read with the reason",
    [Situation],
    ([situation]) => {
      const facts = factsOf(situation);
      const isRead = Action.isAnyOf([
        "document.export",
        "document.history",
        "document.read",
        "workspace.read",
      ]);
      const onWorkspace = Action.isAnyOf([
        "agent.create",
        "workspace.billing",
        "workspace.createDocument",
        "workspace.manageMembers",
      ]);
      const can = (read: "document.read" | "workspace.read") =>
        decide(facts, { _tag: read }).allowed;
      // What the action names must be readable for a refusal to say why.
      const readable = (action: Action) =>
        onWorkspace(action)
          ? can("workspace.read") &&
            (!Action.guards["agent.create"](action) || can("document.read"))
          : can("document.read") &&
            (!Action.guards["thread.resolve"](action) || Predicate.isNotNull(facts.thread));
      Array.forEach(actionsOf(situation), (action) => {
        Option.match(bodyOf(facts, action), {
          onNone: () => undefined,
          onSome: ({ code, message }) => {
            expect(code).toBe(isRead(action) || !readable(action) ? "not-found" : "forbidden");
            expect(code === "not-found" || message === decide(facts, action).reason).toBe(true);
          },
        });
      });
    },
  );
});

const W1 = WorkspaceId.make("w_aaaaaaaaaaaa");
const W2 = WorkspaceId.make("w_bbbbbbbbbbbb");
const D1 = DocumentId.make("doc_aaaaaaaaaaaa");
const D2 = DocumentId.make("doc_bbbbbbbbbbbb");
const ALICE = UserId.make("alice");
const alice: Principal = { kind: "user", userId: ALICE };
const bot: Principal = { agentId: AgentId.make("agt_aaaaaaaaaaaa"), for: ALICE, kind: "agent" };

interface Setup {
  readonly agent?: Facts["agent"];
  readonly grant?: Access;
  readonly kind?: "personal" | "team";
  readonly memberAccess?: FactsDocument["memberAccess"];
  readonly principal?: Principal;
  readonly role?: Role;
  readonly thread?: Facts["thread"];
  readonly visibility?: FactsDocument["visibility"];
}

/** Alice, or the principal named, on document D1 in team workspace W1, which gives members `edit`. */
const example = (setup: Setup): Facts => ({
  agent: Option.getOrNull(Option.fromUndefinedOr(setup.agent)),
  document: {
    id: D1,
    memberAccess: Option.getOrElse(
      Option.fromUndefinedOr(setup.memberAccess),
      () => "edit" as const,
    ),
    visibility: Option.getOrElse(
      Option.fromUndefinedOr(setup.visibility),
      () => "private" as const,
    ),
    workspaceId: W1,
  },
  grants: placed(
    Record.empty<DocumentId, Access>(),
    D1,
    Option.getOrNull(Option.fromUndefinedOr(setup.grant)),
  ),
  memberships: placed(
    Record.empty<WorkspaceId, Role>(),
    W1,
    Option.getOrNull(Option.fromUndefinedOr(setup.role)),
  ),
  principal: Option.getOrElse(Option.fromUndefinedOr(setup.principal), () => alice),
  thread: Option.getOrNull(Option.fromUndefinedOr(setup.thread)),
  workspace: {
    id: W1,
    kind: Option.getOrElse(Option.fromUndefinedOr(setup.kind), () => "team" as const),
  },
});

/** An agent's record in W1 whose scope names D1, or what `change` says instead. */
const scoped = (
  actions: AgentScope["actions"],
  {
    documents = [D1],
    revoked = false,
    workspaceId = W1,
  }: {
    readonly documents?: AgentScope["documents"];
    readonly revoked?: boolean;
    readonly workspaceId?: WorkspaceId;
  } = {},
): Facts["agent"] => ({ revoked, scope: { actions, documents }, workspaceId });

describe("a person's access to a document", () => {
  it.each<readonly [string, Setup, Level]>([
    ["an owner of its workspace has manage", { memberAccess: "none", role: "owner" }, "manage"],
    ["an admin of its workspace has manage", { memberAccess: "none", role: "admin" }, "manage"],
    [
      "a member has the workspace's member access",
      { memberAccess: "comment", role: "member" },
      "comment",
    ],
    [
      "a member has their grant when it is greater",
      { grant: "manage", memberAccess: "read", role: "member" },
      "manage",
    ],
    ["a member keeps member access above their grant", { grant: "read", role: "member" }, "edit"],
    ["a guest has their grant", { grant: "read" }, "read"],
    ["a guest has at most comment", { grant: "manage" }, "comment"],
    [
      "a public document gives the anonymous reader read",
      { principal: ANONYMOUS, visibility: "public" },
      "read",
    ],
    [
      "the public floor does not lower a grant",
      { grant: "comment", visibility: "public" },
      "comment",
    ],
    ["nobody else has anything on a private document", {}, "none"],
  ])("%s", (_, setup, access) => {
    expect(accessOf(example(setup))).toBe(access);
  });
});

describe("an agent's access", () => {
  it.each<readonly [string, Setup, Level]>([
    [
      "comment in its actions allows comment",
      { agent: scoped(["read", "comment"]), role: "member" },
      "comment",
    ],
    [
      "otherwise its ceiling is read",
      { agent: scoped(["read", "progress"]), role: "member" },
      "read",
    ],
    ["it has no more than its person", { agent: scoped(["comment"]), grant: "read" }, "read"],
    [
      "a revoked agent has none",
      { agent: scoped(["comment"], { revoked: true }), role: "owner" },
      "none",
    ],
    [
      "an agent whose scope does not name the document has none",
      {
        agent: scoped(["comment"], { documents: [D2] }),
        role: "owner",
      },
      "none",
    ],
    [
      "an agent of another workspace has none",
      { agent: scoped(["comment"], { workspaceId: W2 }), role: "owner" },
      "none",
    ],
    ["an agent with no record has none", { role: "owner" }, "none"],
  ])("%s", (_, setup, access) => {
    expect(accessOf(example(Struct.assign(setup, { principal: bot })))).toBe(access);
  });
});

describe("the allow table", () => {
  it.each<readonly [string, Setup, Action, boolean]>([
    ["a person with edit writes progress", { role: "member" }, { _tag: "progress.write" }, true],
    [
      "a guest who can comment cannot write the plan",
      { grant: "comment" },
      { _tag: "plan.write" },
      false,
    ],
    [
      "an agent with progress writes it for a person who can edit",
      { agent: scoped(["progress"]), principal: bot, role: "member" },
      { _tag: "progress.write" },
      true,
    ],
    [
      "an agent without progress in its actions cannot",
      { agent: scoped(["read", "comment"]), principal: bot, role: "member" },
      { _tag: "plan.write" },
      false,
    ],
    [
      "an agent cannot write progress for a person who cannot",
      { agent: scoped(["progress"]), grant: "comment", principal: bot },
      { _tag: "progress.write" },
      false,
    ],
    ["a reader reads", { grant: "read" }, { _tag: "document.read" }, true],
    ["a reader exports", { grant: "read" }, { _tag: "document.export" }, true],
    ["a reader cannot comment", { grant: "read" }, { _tag: "document.comment" }, false],
    ["a commenter comments", { grant: "comment" }, { _tag: "document.comment" }, true],
    ["a commenter cannot edit", { grant: "comment" }, { _tag: "document.edit" }, false],
    ["a person with edit edits", { role: "member" }, { _tag: "document.edit" }, true],
    ["a person with edit cannot manage", { role: "member" }, { _tag: "document.manage" }, false],
    ["a person with manage manages", { role: "admin" }, { _tag: "document.manage" }, true],
    ["a person with manage approves a gate", { role: "admin" }, { _tag: "gate.approve" }, true],
    ["a person with edit does not", { role: "member" }, { _tag: "gate.approve" }, false],
    [
      "a reader on the public floor cannot open history",
      { visibility: "public" },
      { _tag: "document.history" },
      false,
    ],
    ["a guest with read opens history", { grant: "read" }, { _tag: "document.history" }, true],
    [
      "the anonymous reader cannot comment on a public document",
      { principal: ANONYMOUS, visibility: "public" },
      { _tag: "document.comment" },
      false,
    ],
    [
      "a commenter cannot resolve a thread that does not exist",
      { grant: "comment" },
      { _tag: "thread.resolve" },
      false,
    ],
    [
      "a commenter resolves anyone's thread",
      { grant: "comment", thread: { rootAuthor: bot } },
      { _tag: "thread.resolve" },
      true,
    ],
    [
      "an agent resolves a thread it started",
      { agent: scoped(["comment"]), principal: bot, role: "member", thread: { rootAuthor: bot } },
      { _tag: "thread.resolve" },
      true,
    ],
    [
      "an agent does not resolve a person's thread",
      { agent: scoped(["comment"]), principal: bot, role: "member", thread: { rootAuthor: alice } },
      { _tag: "thread.resolve" },
      false,
    ],
    ["a member opens the workspace", { role: "member" }, { _tag: "workspace.read" }, true],
    ["a member creates a document", { role: "member" }, { _tag: "workspace.createDocument" }, true],
    [
      "an admin changes a member's role",
      { role: "admin" },
      { _tag: "workspace.manageMembers", from: "member", to: "admin" },
      true,
    ],
    [
      "an admin cannot remove an owner",
      { role: "admin" },
      { _tag: "workspace.manageMembers", from: "owner", to: null },
      false,
    ],
    [
      "an admin cannot make an owner",
      { role: "admin" },
      { _tag: "workspace.manageMembers", from: "admin", to: "owner" },
      false,
    ],
    [
      "an owner removes an owner",
      { role: "owner" },
      { _tag: "workspace.manageMembers", from: "owner", to: null },
      true,
    ],
    [
      "a member cannot manage members",
      { role: "member" },
      { _tag: "workspace.manageMembers", from: null, to: "member" },
      false,
    ],
    [
      "nobody manages a personal workspace's members",
      { kind: "personal", role: "owner" },
      { _tag: "workspace.manageMembers", from: null, to: "member" },
      false,
    ],
    ["an owner manages billing", { role: "owner" }, { _tag: "workspace.billing" }, true],
    ["an admin does not", { role: "admin" }, { _tag: "workspace.billing" }, false],
    [
      "a member creates an agent within their access",
      { memberAccess: "comment", role: "member" },
      { _tag: "agent.create", actions: ["read", "comment"] },
      true,
    ],
    [
      "a member who cannot edit cannot give an agent progress",
      { memberAccess: "comment", role: "member" },
      { _tag: "agent.create", actions: ["progress"] },
      false,
    ],
    [
      "a member who can edit gives an agent progress",
      { role: "member" },
      { _tag: "agent.create", actions: ["read", "progress"] },
      true,
    ],
    [
      "a member cannot create an agent for a document they cannot read",
      { memberAccess: "none", role: "member" },
      { _tag: "agent.create", actions: ["read"] },
      false,
    ],
  ])("%s", (_, setup, action, allowed) => {
    expect(decide(example(setup), action).allowed).toBe(allowed);
  });

  it.each([
    ["document.edit", "Only a signed-in person can edit a document."],
    ["document.manage", "Only a signed-in person can manage a document."],
    ["gate.approve", "Only a person can approve a gate."],
  ] as const)(
    "refuses an agent %s with the reason, since it can read the document",
    (_tag, message) => {
      expect(
        bodyOf(example({ agent: scoped(["read"]), principal: bot, role: "owner" }), { _tag }),
      ).toEqual(Option.some({ code: "forbidden", message }));
    },
  );

  it("answers a denied read of a private document as it answers a missing one", () => {
    const denied = bodyOf(example({ principal: ANONYMOUS }), { _tag: "document.read" });
    expect(denied).toEqual(Option.some({ code: "not-found", message: "No such document." }));
    expect(
      bodyOf(Struct.evolve(example({}), { document: () => null }), { _tag: "document.read" }),
    ).toEqual(denied);
  });

  it("refuses a member an agent for a document of another workspace they can read", () => {
    const elsewhere = withDocument(example({ grant: "read", role: "member" }), (document) =>
      Struct.evolve(document, { workspaceId: () => W2 }),
    );
    const create: Action = { _tag: "agent.create", actions: ["read"] };
    expect(decide(elsewhere, { _tag: "document.read" }).allowed).toBe(true);
    expect(bodyOf(elsewhere, create)).toEqual(
      Option.some({
        code: "forbidden",
        message: "An agent can reach only documents in its own workspace.",
      }),
    );
  });

  it("answers resolving a thread that does not exist as a missing thread", () => {
    expect(bodyOf(example({ grant: "comment" }), { _tag: "thread.resolve" })).toEqual(
      Option.some({ code: "not-found", message: "No such thread." }),
    );
  });

  it("answers a reader's denied write with the reason, and a stranger's as a missing document", () => {
    expect(bodyOf(example({ grant: "read" }), { _tag: "document.edit" })).toEqual(
      Option.some({ code: "forbidden", message: "You cannot edit this document." }),
    );
    expect(bodyOf(example({}), { _tag: "document.edit" })).toEqual(
      Option.some({ code: "not-found", message: "No such document." }),
    );
  });

  it("answers a member's denied workspace write with the reason, and a stranger's as a missing workspace", () => {
    expect(bodyOf(example({ role: "member" }), { _tag: "workspace.billing" })).toEqual(
      Option.some({ code: "forbidden", message: "Only an owner can manage billing." }),
    );
    expect(bodyOf(example({ grant: "comment" }), { _tag: "workspace.billing" })).toEqual(
      Option.some({ code: "not-found", message: "No such workspace." }),
    );
  });
});
