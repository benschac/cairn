import { Array, Match, Option, Order, Predicate, Record, Schema, Struct } from "effect";

import {
  Access,
  AgentScope,
  Document,
  DocumentId,
  Forbidden,
  NotFound,
  Principal,
  Role,
  Workspace,
  WorkspaceId,
  atLeast,
} from "@prddd/contract/hosted";

// The hosted policy (spec.hosted-launch.policy): the one place that says whether a principal may act.
// It is pure, takes no subscription input, and allows nothing that a rule below does not allow.

/** What a principal has on a document: an `Access`, or `none` below all of them. */
export const Level = Schema.Union([Schema.Literal("none"), Access]);
export type Level = typeof Level.Type;

/**
 * What `decide` knows about one request, as the Worker loads it from D1. `memberships` and `grants`
 * are the person's, or an agent's delegating person's. `null` is a thing the request does not name
 * or that does not exist, and both get the same answer.
 */
export const Facts = Schema.Struct({
  agent: Schema.NullOr(
    Schema.Struct({ revoked: Schema.Boolean, scope: AgentScope, workspaceId: WorkspaceId }),
  ),
  document: Schema.NullOr(
    Document.mapFields(Struct.pick(["id", "memberAccess", "visibility", "workspaceId"])),
  ),
  grants: Schema.Record(DocumentId, Access),
  memberships: Schema.Record(WorkspaceId, Role),
  principal: Principal,
  thread: Schema.NullOr(Schema.Struct({ rootAuthor: Principal })),
  workspace: Schema.NullOr(Workspace.mapFields(Struct.pick(["id", "kind"]))),
});
export type Facts = typeof Facts.Type;

type FactsDocument = NonNullable<Facts["document"]>;

/**
 * Something a principal asks to do, one case per line of the allow table. Changing members says
 * whose role changes: `from` is their role now, `null` for someone not yet a member, and `to` the
 * role after, `null` for a removal. Creating an agent is asked once for each document its scope
 * names, with the document in `Facts`, and says what the agent may do there.
 */
export const Action = Schema.TaggedUnion({
  "agent.create": { actions: AgentScope.fields.actions },
  "document.comment": {},
  "document.edit": {},
  "document.export": {},
  "document.history": {},
  "document.manage": {},
  "document.read": {},
  "gate.approve": {},
  "plan.write": {},
  "progress.write": {},
  "thread.resolve": {},
  "workspace.billing": {},
  "workspace.createDocument": {},
  "workspace.manageMembers": { from: Schema.NullOr(Role), to: Schema.NullOr(Role) },
  "workspace.read": {},
});
export type Action = typeof Action.Type;

/** Whether the principal may act, its access to the document in `Facts`, and why. */
export const Decision = Schema.Struct({
  access: Level,
  allowed: Schema.Boolean,
  reason: Schema.String,
});
export type Decision = typeof Decision.Type;

/** `Level` in the order of `Access`, with `none` first. */
const byLevel: Order.Order<Level> = Order.mapInput(Order.Number, (level: Level) =>
  Option.getOrElse(
    Array.findFirstIndex(Array.prepend(Access.literals, "none"), (each) => each === level),
    () => 0,
  ),
);
const higher = Order.max(byLevel);
const lower = Order.min(byLevel);

/** Rules 1 to 3: a person's access to a document from their role in its workspace and their grant. */
const personAccess = (facts: Facts, document: FactsDocument): Level => {
  const grant = Option.getOrElse(Record.get(facts.grants, document.id), (): Level => "none");
  return Option.match(Record.get(facts.memberships, document.workspaceId), {
    // A guest: their grant, but at most comment.
    onNone: () => lower(grant, "comment"),
    onSome: (role) => (role === "member" ? higher(document.memberAccess, grant) : "manage"),
  });
};

/** Rule 4, the public floor: a public document gives everyone at least `read`. */
const floored = (document: FactsDocument, access: Level): Level =>
  document.visibility === "public" ? higher(access, "read") : access;

/** What an agent's scope allows: `comment` when its actions name it, otherwise `read`. */
const ceilingOf = (scope: AgentScope): Access =>
  Array.contains(scope.actions, "comment") ? "comment" : "read";

/** An agent reaches a document only when it is not revoked and its scope names it, in its workspace. */
const reaches = (agent: NonNullable<Facts["agent"]>, document: FactsDocument): boolean =>
  !agent.revoked &&
  agent.workspaceId === document.workspaceId &&
  Array.contains(agent.scope.documents, document.id);

/**
 * The principal's access to the document in `Facts`, with the public floor or without it. An
 * anonymous reader has no memberships or grants, whatever `Facts` holds.
 */
const accessOf = (facts: Facts, floor: boolean): Level =>
  Option.match(Option.fromNullOr(facts.document), {
    onNone: () => "none",
    onSome: (document) => {
      const withFloor = (access: Level) => (floor ? floored(document, access) : access);
      return Match.value(facts.principal).pipe(
        Match.discriminatorsExhaustive("kind")({
          agent: () =>
            Option.match(Option.fromNullOr(facts.agent), {
              onNone: (): Level => "none",
              onSome: (agent) =>
                reaches(agent, document)
                  ? lower(withFloor(personAccess(facts, document)), ceilingOf(agent.scope))
                  : "none",
            }),
          anonymous: () => withFloor("none"),
          user: () => withFloor(personAccess(facts, document)),
        }),
      );
    },
  });

/** The `Access` an agent's action needs its creator to have: progress is a write, so `edit`. */
const neededFor = Match.type<AgentScope["actions"][number]>().pipe(
  Match.when("comment", (): Access => "comment"),
  Match.when("progress", (): Access => "edit"),
  Match.when("read", (): Access => "read"),
  Match.exhaustive,
);

const samePrincipal = Schema.toEquivalence(Principal);

/** A condition of a rule and the reason a denial gives when it does not hold. */
type Check = readonly [holds: boolean, reason: string];

/**
 * Whether `facts.principal` may do `action`. It denies unless a rule allows. Every HTTP route, room
 * write, search, preview and live subscription asks it.
 */
export const decide = (facts: Facts, action: Action): Decision => {
  const access = accessOf(facts, true);
  const isPerson = facts.principal.kind === "user";
  const isAgent = facts.principal.kind === "agent";
  const isAnonymous = facts.principal.kind === "anonymous";
  // The role in the workspace the request names. Only a person's counts: every rule that reads it
  // asks for a person first.
  const role = Option.flatMap(Option.fromNullOr(facts.workspace), (workspace) =>
    Record.get(facts.memberships, workspace.id),
  );
  const isMember = Option.isSome(role);
  const isOwner = Option.contains(role, "owner");
  const scopeAllows = (each: AgentScope["actions"][number]) =>
    Option.exists(Option.fromNullOr(facts.agent), (agent) =>
      Array.contains(agent.scope.actions, each),
    );

  const rule = (allowed: string, ...checks: ReadonlyArray<Check>): Decision =>
    Option.match(
      Array.findFirst(checks, ([holds]) => !holds),
      {
        onNone: () => ({ access, allowed: true, reason: allowed }),
        onSome: ([, reason]) => ({ access, allowed: false, reason }),
      },
    );

  const canRead: Check = [atLeast(access, "read"), "You cannot read this document."];
  const person = (doing: string): Check => [isPerson, `Only a signed-in person can ${doing}.`];
  const member: Check = [isMember, "You are not a member of this workspace."];
  const comment = (): ReadonlyArray<Check> => [
    [!isAnonymous, "Sign in to comment."],
    [atLeast(access, "comment"), "You cannot comment on this document."],
  ];
  const planWrite = () =>
    Match.value(facts.principal).pipe(
      Match.discriminatorsExhaustive("kind")({
        agent: () =>
          rule(
            "An agent with progress in its scope writes progress for a person who can edit.",
            canRead,
            [scopeAllows("progress"), "This agent's scope does not include progress."],
            [
              Option.exists(Option.fromNullOr(facts.document), (document) =>
                atLeast(personAccess(facts, document), "edit"),
              ),
              "The person this agent acts for cannot edit this document.",
            ],
          ),
        anonymous: () =>
          rule("An anonymous reader never writes.", [
            false,
            "Sign in to write a plan or progress.",
          ]),
        user: () =>
          rule("A person with edit writes the plan and progress.", [
            atLeast(access, "edit"),
            "You cannot edit this document.",
          ]),
      }),
    );

  return Action.match(action, {
    "agent.create": ({ actions }) =>
      rule(
        "A member creates an agent for a document they can read, within their own access.",
        person("create an agent"),
        member,
        [
          Option.exists(
            Option.all([Option.fromNullOr(facts.document), Option.fromNullOr(facts.workspace)]),
            ([document, workspace]) => document.workspaceId === workspace.id,
          ),
          "An agent can reach only documents in its own workspace.",
        ],
        // Every action needs at least read, so this also asks that they can read the document.
        [
          Array.every(actions, (each) => atLeast(access, neededFor(each))),
          "An agent cannot be given more than your own access to this document.",
        ],
      ),
    "document.comment": () => rule("Access is at least comment.", ...comment()),
    "document.edit": () =>
      rule("A person with edit saves, restores and renames.", person("edit a document"), [
        atLeast(access, "edit"),
        "You cannot edit this document.",
      ]),
    "document.export": () => rule("Access is at least read.", canRead),
    "document.history": () =>
      rule("Access without the public floor is at least read.", canRead, [
        atLeast(accessOf(facts, false), "read"),
        "Only a member or someone the document is shared with can open its history.",
      ]),
    "document.manage": () =>
      rule(
        "A person with manage changes visibility, grants and invitations.",
        person("manage a document"),
        [atLeast(access, "manage"), "You cannot manage this document."],
      ),
    "document.read": () => rule("Access is at least read.", canRead),
    "gate.approve": () =>
      rule(
        "A person with manage approves a gate.",
        [isPerson, "Only a person can approve a gate."],
        [atLeast(access, "manage"), "Approving a gate needs manage on this document."],
      ),
    "plan.write": planWrite,
    "progress.write": planWrite,
    "thread.resolve": () =>
      rule(
        "A commenter resolves a thread; an agent only one it started.",
        ...comment(),
        [Predicate.isNotNull(facts.thread), "There is no such thread."],
        [
          !isAgent ||
            Option.exists(Option.fromNullOr(facts.thread), ({ rootAuthor }) =>
              samePrincipal(rootAuthor, facts.principal),
            ),
          "An agent can resolve only a thread it started.",
        ],
      ),
    "workspace.billing": () =>
      rule("An owner manages billing.", person("manage billing"), member, [
        isOwner,
        "Only an owner can manage billing.",
      ]),
    "workspace.createDocument": () =>
      rule("A member creates documents.", person("create a document"), member),
    "workspace.manageMembers": ({ from, to }) =>
      rule(
        "An owner or admin of a team workspace manages its members.",
        person("manage members"),
        member,
        [
          Option.exists(Option.fromNullOr(facts.workspace), ({ kind }) => kind === "team"),
          "A personal workspace has no members to manage.",
        ],
        [isOwner || Option.contains(role, "admin"), "Only an owner or admin can manage members."],
        [
          isOwner || (from !== "owner" && to !== "owner"),
          "Only an owner can make, change or remove an owner.",
        ],
      ),
    "workspace.read": () =>
      rule(
        "A member sees the workspace's documents, members and agents.",
        person("open a workspace"),
        member,
      ),
  });
};

/** A thing an action names. */
type Target = "document" | "thread" | "workspace";

/** The `NotFound` for a target: a missing one and a hidden one get the same body. */
const notFoundOf = (target: Target): NotFound =>
  new NotFound({
    message: Match.value(target).pipe(
      Match.when("document", () => "No such document."),
      Match.when("thread", () => "No such thread."),
      Match.when("workspace", () => "No such workspace."),
      Match.exhaustive,
    ),
  });

/**
 * What an action names, outermost first, each of which must be readable before a refusal can say
 * why, and whether the action only reads.
 */
interface Shape {
  readonly reads: boolean;
  readonly targets: Array.NonEmptyReadonlyArray<Target>;
}

const readsDocument: Shape = { reads: true, targets: ["document"] };
const writesDocument: Shape = { reads: false, targets: ["document"] };
const writesWorkspace: Shape = { reads: false, targets: ["workspace"] };

const shapeOf = Action.match({
  "agent.create": (): Shape => ({ reads: false, targets: ["workspace", "document"] }),
  "document.comment": () => writesDocument,
  "document.edit": () => writesDocument,
  "document.export": () => readsDocument,
  "document.history": () => readsDocument,
  "document.manage": () => writesDocument,
  "document.read": () => readsDocument,
  "gate.approve": () => writesDocument,
  "plan.write": () => writesDocument,
  "progress.write": () => writesDocument,
  "thread.resolve": (): Shape => ({ reads: false, targets: ["document", "thread"] }),
  "workspace.billing": () => writesWorkspace,
  "workspace.createDocument": () => writesWorkspace,
  "workspace.manageMembers": () => writesWorkspace,
  "workspace.read": (): Shape => ({ reads: true, targets: ["workspace"] }),
});

/**
 * How the Worker answers a denial, or `None` when `decide` allows the action. A denied read, or a
 * denied write on something the principal cannot read, is `NotFound` with the body a missing ID
 * gets, so the answer says nothing about whether the thing exists: the Worker asks with that fact
 * `null` for an ID that does not exist. A denied write on something the principal can read is
 * `Forbidden` with the decision's reason.
 */
export const denialOf = (facts: Facts, action: Action): Option.Option<NotFound | Forbidden> => {
  const decision = decide(facts, action);
  const { reads, targets } = shapeOf(action);
  const readable = (target: Target): boolean =>
    Match.value(target).pipe(
      Match.when("document", () => decide(facts, { _tag: "document.read" }).allowed),
      Match.when("thread", () => Predicate.isNotNull(facts.thread)),
      Match.when("workspace", () => decide(facts, { _tag: "workspace.read" }).allowed),
      Match.exhaustive,
    );
  return decision.allowed
    ? Option.none()
    : Option.some(
        Option.match(
          Array.findFirst(targets, (target) => !readable(target)),
          {
            onNone: (): NotFound | Forbidden =>
              reads
                ? notFoundOf(Array.headNonEmpty(targets))
                : new Forbidden({ message: decision.reason }),
            onSome: notFoundOf,
          },
        ),
      );
};
