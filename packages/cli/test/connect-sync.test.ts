import { createHash } from "node:crypto";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { SharedTrace } from "@prddd/contract/hosted";
import { traceOf } from "@prddd/core/trace";
import {
  Array,
  ConfigProvider,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Record,
  Redacted,
  Ref,
  Schema,
  String,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { hostedTransport } from "../src/commands/connect.ts";
import { replaceIfUnchanged, syncOnce } from "../src/connect-sync.ts";
import { saveCredential } from "../src/credentials.ts";
import { Git } from "../src/git.ts";
import { loadTraceInput } from "../src/load-trace.ts";
import { MainCheckout } from "../src/main-checkout.ts";

const origin = "https://prddd.example";
const workspaceId = "w_123456789012";
const documentId = "doc_abcdefgh1234";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const at = "2026-11-02T10:00:00.000Z";
const ada = { name: "Ada", principal: { kind: "user", userId: "u_ada" } };
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const sharedJson = Schema.fromJsonString(SharedTrace);
const SaveBody = Schema.Struct({
  base: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["prd", "spec"]),
  markdown: Schema.String,
});
const EventsBody = Schema.Struct({
  events: Schema.Array(
    Schema.Struct({ id: Schema.String, event: Schema.Struct({ actor: Schema.String }) }),
  ),
});
const UploadBody = Schema.Struct({ manifestHash: Schema.String, snapshot: Schema.Unknown });
type Synced = Effect.Success<ReturnType<typeof syncOnce>>;

interface Revision {
  readonly id: string;
  readonly kind: "prd" | "spec";
  readonly markdown: string;
  readonly number: number;
}
interface Approval {
  readonly task: string;
  readonly prdRevision: string;
  readonly at: string;
}

/**
 * The hosted API's side of a sync, held in memory: revisions with their base check, events stored
 * once by ID, the plan's hash and the room's approvals. A request with a token it does not know, or
 * the agent's once `revoked` is set, is `401`.
 */
const makeHosted = () => {
  const hosted = {
    revisions: [] as Array<Revision>,
    events: [] as Array<{ readonly id: string; readonly actor: string; readonly token: string }>,
    eventPaths: [] as Array<string>,
    batches: [] as Array<number>,
    saves: [] as Array<{ readonly base: string | null; readonly token: string }>,
    uploads: 0,
    manifestHashes: [] as Array<string>,
    traceHash: null as string | null,
    approvals: [] as Array<Approval>,
    revoked: false,
    tokens: ["person", "agent"],
    /** Runs once, as the next hosted revision is read: where a person saves a file during a sync. */
    beforeRead: null as null | (() => Promise<void>),
    /** Runs once, as the next save arrives: where a person edits a file during the save. */
    beforeSave: null as null | (() => Promise<void>),
    /** What the Worker stores for the text it was sent: it gives sections their IDs. */
    stored: (markdown: string): string => markdown,
  };
  const add = (kind: "prd" | "spec", markdown: string) => {
    const revision: Revision = {
      id: "rev_" + String.padStart(12, "0")(`${hosted.revisions.length + 1}`),
      kind,
      markdown,
      number: Array.length(Array.filter(hosted.revisions, (r) => r.kind === kind)) + 1,
    };
    hosted.revisions.push(revision);
    return revision;
  };
  const current = (kind: "prd" | "spec") =>
    Array.findLast(hosted.revisions, (r) => r.kind === kind);
  const record = ({ markdown: _, ...revision }: Revision) => ({
    ...revision,
    author: ada,
    at,
    bytes: Buffer.byteLength(_),
    documentId,
    hash: sha256(_),
    parent: null,
    restoredFrom: null,
  });
  const body = (revision: Revision) => ({ ...record(revision), markdown: revision.markdown });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const route = request.method + " " + new URL(request.url).pathname;
    const token = String.replace("Bearer ", "")(request.headers.get("authorization") ?? "");
    const refused = Response.json({ code: "unauthenticated", message: "Sign in" }, { status: 401 });
    if (!Array.contains(hosted.tokens, token) || (token === "agent" && hosted.revoked))
      return refused;
    const prefix = "/api/documents/" + documentId;
    if (route === "GET " + prefix)
      return Response.json({
        access: "edit",
        createdAt: at,
        createdBy: "u_ada",
        current: {
          prd: Option.getOrNull(Option.map(current("prd"), (r) => r.id)),
          spec: Option.getOrNull(Option.map(current("spec"), (r) => r.id)),
        },
        hasPlan: false,
        id: documentId,
        markdown: "",
        memberAccess: "edit",
        title: "Launch plan",
        updatedAt: at,
        visibility: "private",
        workspaceId,
      });
    const revision = Array.findFirst(hosted.revisions, (r) =>
      String.endsWith("/revisions/" + r.id)(route),
    );
    if (request.method === "GET" && Option.isSome(revision)) {
      const before = hosted.beforeRead;
      hosted.beforeRead = null;
      if (before !== null) await before();
      return Response.json(body(revision.value));
    }
    if (route === "POST " + prefix + "/revisions") {
      const save = Schema.decodeUnknownSync(SaveBody)(await request.json());
      hosted.saves.push({ base: save.base, token });
      const before = hosted.beforeSave;
      hosted.beforeSave = null;
      if (before !== null) await before();
      const now = current(save.kind);
      if (save.base !== Option.getOrNull(Option.map(now, (r) => r.id)))
        return Response.json(
          {
            code: "stale-revision",
            message: "stale",
            current: Option.getOrNull(Option.map(now, body)),
          },
          { status: 409 },
        );
      return Response.json(body(add(save.kind, hosted.stored(save.markdown))), { status: 201 });
    }
    if (request.method === "POST" && String.endsWith("/events")(route)) {
      hosted.eventPaths.push(route);
      const { events } = Schema.decodeUnknownSync(EventsBody)(await request.json());
      hosted.batches.push(Array.length(events));
      const fresh = Array.filter(
        events,
        (e) => !Array.some(hosted.events, (stored) => stored.id === e.id),
      );
      Array.forEach(fresh, (e) => hosted.events.push({ id: e.id, actor: e.event.actor, token }));
      return Response.json({ stored: Array.length(fresh) });
    }
    if (route === "GET " + prefix + "/state")
      return Response.json({
        approvals: Array.map(hosted.approvals, (a) => ({
          at: a.at,
          by: ada,
          inputs: {
            head: null,
            plan: "plan_000000000001",
            prdRevision: a.prdRevision,
            specRevision: null,
          },
          task: a.task,
        })),
        revisions: Array.map(hosted.revisions, record),
        seq: 0,
        threads: [],
        traceHash: hosted.traceHash,
      });
    if (route === "POST " + prefix + "/plan") {
      const upload = Schema.decodeUnknownSync(UploadBody)(await request.json());
      const snapshot = Schema.decodeUnknownSync(SharedTrace)(upload.snapshot);
      hosted.traceHash = sha256(Schema.encodeSync(sharedJson)(snapshot));
      hosted.uploads += 1;
      hosted.manifestHashes.push(upload.manifestHash);
      return Response.json({
        documentId,
        id: "plan_000000000001",
        manifestHash: upload.manifestHash,
        source: { prdHash: null, prdRevision: null, specRevision: null },
        uploadedAt: at,
        uploadedBy: ada,
      });
    }
    return Response.json({ code: "not-found", message: route }, { status: 404 });
  };
  return { hosted, add, fetch };
};

/** A repository connected to the hosted PRD at its first revision, with `files` in `.cairn/`. */
const connected = <A, E>(
  options: {
    readonly files?: Record<string, string>;
    readonly agent?: boolean;
    readonly person?: boolean;
    readonly manifestDuringLog?: string;
  },
  body: (input: {
    readonly root: string;
    readonly sync: Effect.Effect<Synced, unknown>;
    readonly fake: ReturnType<typeof makeHosted>;
    readonly read: (name: string) => Effect.Effect<string, unknown>;
    readonly write: (name: string, text: string) => Effect.Effect<void, unknown>;
    /** Sets a file's modification time to `seconds` after 1970. */
    readonly age: (name: string, seconds: number) => Effect.Effect<void, unknown>;
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const root = yield* fs.makeTempDirectoryScoped();
    const fake = makeHosted();
    const first = fake.add("prd", "# Launch plan\n");
    const cairn = path.join(root, ".cairn");
    yield* fs.makeDirectory(cairn);
    const connection = encodeJson({
      version: 1,
      origin,
      workspaceId,
      documentId,
      prd: { revision: first.id, hash: sha256(first.markdown) },
      spec: null,
      approvalsSeen: [],
    });
    const files = {
      "prd.md": first.markdown,
      "connect.json": connection + "\n",
      ...options.files,
    };
    yield* Effect.forEach(Record.toEntries(files), ([name, text]) =>
      fs.writeFileString(path.join(cairn, name), text),
    );
    // A manifest written while the trace reads git, as `prd plan` could write one mid-sync.
    const firstLog = yield* Ref.make(true);
    const git = Layer.effect(
      Git,
      Effect.gen(function* () {
        const inner = yield* Git;
        const rewrite = Effect.flatMap(Ref.getAndSet(firstLog, false), (isFirst) =>
          isFirst && options.manifestDuringLog !== undefined
            ? Effect.orDie(
                fs.writeFileString(path.join(cairn, "manifest.json"), options.manifestDuringLog),
              )
            : Effect.void,
        );
        return Git.of({
          ...inner,
          log: (manifest) => Effect.andThen(rewrite, inner.log(manifest)),
        });
      }),
    ).pipe(Layer.provideMerge(Git.memory("main")));
    const repo = Layer.mergeAll(
      MainCheckout.fixed(root),
      git,
      Layer.succeed(FetchHttpClient.Fetch, fake.fetch),
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: home })),
    );
    if (options.person !== false)
      yield* saveCredential(origin, Redacted.make("person")).pipe(Effect.provide(repo));
    if (options.agent === true)
      yield* saveCredential(origin, Redacted.make("agent"), {
        name: "ci",
        document: documentId,
      }).pipe(Effect.provide(repo));
    const sync = syncOnce().pipe(
      hostedTransport,
      Effect.provide(Layer.provideMerge(repo, NodeServices.layer)),
    );
    return yield* body({
      root,
      sync,
      fake,
      read: (name) => fs.readFileString(path.join(cairn, name)),
      write: (name, text) => fs.writeFileString(path.join(cairn, name), text),
      age: (name, seconds) => fs.utimes(path.join(cairn, name), seconds, seconds),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined;

it.live("each direction of the document step works, and a conflict leaves prd.md unchanged", () =>
  connected({}, ({ sync, fake, read, write, age }) =>
    Effect.gen(function* () {
      yield* write("prd.md", "# Launch plan\n\nLocal edit.\n");
      const pushed = yield* sync;
      const saved = Option.getOrThrow(Array.last(fake.hosted.revisions));
      expect(saved.markdown).toBe("# Launch plan\n\nLocal edit.\n");
      expect(fake.hosted.saves).toEqual([{ base: "rev_000000000001", token: "person" }]);
      expect(pushed.prd.revision).toBe(saved.id);

      const remote = fake.add("prd", "# Launch plan\n\nHosted edit.\n");
      const pulled = yield* sync;
      const pulledText = yield* read("prd.md");
      expect(pulledText).toBe(remote.markdown);
      expect(pulled.prd).toEqual({ revision: remote.id, hash: sha256(remote.markdown) });

      const mine = "# Launch plan\n\nMine, unsynced.\n";
      yield* write("prd.md", mine);
      const theirs = fake.add("prd", "# Launch plan\n\nTheirs.\n");
      const refused = yield* Effect.exit(sync);
      expect(failureOf(refused)).toMatchObject({
        message:
          "Both .cairn/prd.md and the hosted PRD changed since the last sync. Merge them, then run prd connect sync.",
      });
      const keptText = yield* read("prd.md");
      const copy = yield* read("prd.hosted.md");
      expect(keptText).toBe(mine);
      expect(copy).toBe(theirs.markdown);
      const kept = yield* read("connect.json");
      expect(kept).toContain(remote.id);

      // Running the sync again without merging keeps the conflict and publishes nothing.
      yield* age("prd.md", 100);
      yield* age("prd.hosted.md", 200);
      const unmerged = yield* Effect.exit(sync);
      expect(Exit.isFailure(unmerged)).toBe(true);
      expect(fake.hosted.saves).toHaveLength(1);
      const stillMine = yield* read("prd.md");
      expect(stillMine).toBe(mine);

      yield* age("prd.hosted.md", 200);
      yield* write("prd.md", "# Launch plan\n\nMine and theirs.\n");
      const resolved = yield* sync;
      expect(Option.getOrThrow(Array.last(fake.hosted.saves)).base).toBe(theirs.id);
      expect(resolved.prd.hash).toBe(sha256("# Launch plan\n\nMine and theirs.\n"));
      const left = yield* Effect.exit(read("prd.hosted.md"));
      expect(Exit.isFailure(left)).toBe(true);
    }),
  ),
);

const two = (n: number) => String.padStart(2, "0")(`${n}`);
const statusLine = (n: number, actor = "orchestrator") =>
  encodeJson({
    actor,
    status: "running",
    taskId: `t${n % 7}`,
    ts: `2026-01-01T00:${two(Math.floor(n / 60))}:${two(n % 60)}Z`,
    v: 1,
  });

it.live("3,000 events sent twice are stored once, in batches of at most 500", () =>
  connected(
    {
      files: {
        "events.jsonl":
          Array.join(
            Array.makeBy(3000, (n) => statusLine(n)),
            "\n",
          ) +
          "\n" +
          String.slice(0, 20)(statusLine(3000)),
      },
    },
    ({ sync, fake }) =>
      Effect.gen(function* () {
        yield* sync;
        yield* sync;
        expect(fake.hosted.events).toHaveLength(3000);
        expect(fake.hosted.batches).toEqual(Array.makeBy(12, () => 500));
      }),
  ),
);

it.live(
  "an agent's events land in the PRD connect.json names, and a document saves as the person",
  () =>
    connected(
      {
        agent: true,
        files: {
          "events.jsonl": statusLine(1) + "\n" + statusLine(2, "human:Ada") + "\n",
          "prd.md": "# Launch plan\n\nLocal edit.\n",
        },
      },
      ({ sync, fake }) =>
        Effect.gen(function* () {
          yield* sync;
          expect(fake.hosted.eventPaths).toEqual([`POST /api/documents/${documentId}/events`]);
          expect(Array.map(fake.hosted.events, (e) => [e.token, e.actor])).toEqual([
            ["agent", "orchestrator"],
          ]);
          expect(Array.map(fake.hosted.saves, (s) => s.token)).toEqual(["person"]);
        }),
    ),
);

it.live("a conflict event stays on this machine and the events around it are sent", () =>
  connected(
    {
      files: {
        "events.jsonl":
          statusLine(1) +
          "\n" +
          encodeJson({
            action: "hold",
            detail: "held behind t1",
            files: ["src/store.ts"],
            first: null,
            kind: "conflict",
            other: "t1",
            score: 0.72,
            taskId: "t2",
            ts: "2026-01-01T00:00:05Z",
            v: 1,
          }) +
          "\n" +
          statusLine(2) +
          "\n",
      },
    },
    ({ sync, fake }) =>
      Effect.gen(function* () {
        yield* sync;
        expect(Array.map(fake.hosted.events, (e) => e.actor)).toEqual([
          "orchestrator",
          "orchestrator",
        ]);
      }),
  ),
);

it.live("after the agent is revoked the next sync fails with what to do", () =>
  connected({ agent: true, files: { "events.jsonl": statusLine(1) + "\n" } }, ({ sync, fake }) =>
    Effect.gen(function* () {
      yield* sync;
      fake.hosted.revoked = true;
      const refused = yield* Effect.exit(sync);
      expect(failureOf(refused)).toMatchObject({
        message: "This agent's credential was revoked. Run prd connect agent ci again.",
      });
    }),
  ),
);

const task = (id: string, gated: boolean) => ({
  branch: `plan/01-${id}`,
  commits: [],
  dependsOn: [],
  files: ["src/store.ts"],
  humanGate: { reasons: gated ? ["tag:human"] : [], required: gated },
  id,
  model: "sonnet",
  parent: null,
  prdSections: ["prd.store"],
  reasoning: "high",
  sessions: [],
  specSections: ["spec.store"],
  status: "pending",
  title: `Title of ${id}`,
  worktree: null,
});

it.live("an approval made in the room is appended once, and status then shows the task done", () =>
  connected(
    {
      files: {
        "prd.md": "# Launch plan\n",
        "spec.md": "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n",
        "manifest.json": encodeJson({
          baseBranch: "main",
          feature: "product",
          tasks: [task("t1", true)],
          version: 1,
        }),
        "events.jsonl":
          encodeJson({ status: "running", taskId: "t1", ts: "2026-01-01T00:01:00Z", v: 1 }) +
          "\n" +
          encodeJson({ status: "done", taskId: "t1", ts: "2026-01-01T00:02:00Z", v: 1 }) +
          "\n",
      },
    },
    ({ root, sync, fake, read }) =>
      Effect.gen(function* () {
        // The spec file is new locally, so the first sync saves it as the hosted spec.
        yield* sync;
        yield* sync;
        // An unchanged trace is not uploaded again.
        expect(fake.hosted.uploads).toBe(1);
        fake.hosted.approvals.push({ task: "t1", prdRevision: "rev_000000000001", at });
        const first = yield* sync;
        yield* sync;
        expect(fake.hosted.saves).toHaveLength(1);
        const appended = yield* read("events.jsonl");
        const lines = Array.filter(String.split(appended, "\n"), (line) =>
          String.includes("approved in")(line),
        );
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain(`"actor":"human:Ada"`);
        expect(lines[0]).toContain(`approved in ${origin} against PRD revision 1`);
        expect(first.approvalsSeen).toHaveLength(1);
        const trace = yield* Effect.map(loadTraceInput, traceOf).pipe(
          Effect.provide(Layer.mergeAll(MainCheckout.fixed(root), Git.memory("main"))),
        );
        expect(Array.map(trace.tasks, (t) => [t.id, t.status])).toEqual([["t1", "done"]]);
        // The same person approves the task again later: that is a second approval, not a retry.
        fake.hosted.approvals.push({
          task: "t1",
          prdRevision: "rev_000000000001",
          at: "2099-01-01T00:00:00.000Z",
        });
        yield* sync;
        const twice = yield* read("events.jsonl");
        expect(
          Array.filter(String.split(twice, "\n"), (line) => String.includes("approved in")(line)),
        ).toHaveLength(2);
      }),
  ),
);

it.live(
  "an agent with no person session reports progress and leaves a local edit for a person",
  () =>
    connected(
      {
        agent: true,
        person: false,
        files: {
          "events.jsonl": statusLine(1) + "\n",
          "prd.md": "# Launch plan\n\nLocal edit.\n",
        },
      },
      ({ sync, fake, read }) =>
        Effect.gen(function* () {
          const synced = yield* sync;
          expect(fake.hosted.saves).toHaveLength(0);
          expect(Array.map(fake.hosted.events, (e) => e.token)).toEqual(["agent"]);
          expect(synced.prd.revision).toBe("rev_000000000001");
          const kept = yield* read("prd.md");
          expect(kept).toBe("# Launch plan\n\nLocal edit.\n");
        }),
    ),
);

it.live("an agent with only a token does not upload a plan while a document edit waits", () =>
  connected(
    {
      agent: true,
      person: false,
      files: {
        "prd.md": "# Launch plan\n\nDraft not yet saved.\n",
        "manifest.json": encodeJson({
          baseBranch: "main",
          feature: "product",
          tasks: [task("t1", false)],
          version: 1,
        }),
      },
    },
    ({ sync, fake }) =>
      Effect.gen(function* () {
        yield* sync;
        expect(fake.hosted.uploads).toBe(0);
        expect(fake.hosted.saves).toHaveLength(0);
      }),
  ),
);

it.live("a conflict holds the plan, and its copy is removed once both sides agree", () =>
  connected(
    {
      files: {
        "spec.md": "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n",
        "manifest.json": encodeJson({
          baseBranch: "main",
          feature: "product",
          tasks: [task("t1", false)],
          version: 1,
        }),
      },
    },
    ({ sync, fake, read, write }) =>
      Effect.gen(function* () {
        const same = "# Launch plan\n\nBoth wrote this.\n";
        yield* write("prd.md", same);
        fake.add("prd", "# Launch plan\n\nTheirs.\n");
        const refused = yield* Effect.exit(sync);
        expect(Exit.isFailure(refused)).toBe(true);
        // The trace carries the unsynced local text, so no plan goes up during the conflict.
        expect(fake.hosted.uploads).toBe(0);
        const agreed = fake.add("prd", same);
        const synced = yield* sync;
        expect(fake.hosted.uploads).toBe(1);
        expect(synced.prd.revision).toBe(agreed.id);
        const left = yield* Effect.exit(read("prd.hosted.md"));
        expect(Exit.isFailure(left)).toBe(true);
      }),
  ),
);

const withPlan = {
  "spec.md": "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n",
  "manifest.json": encodeJson({
    baseBranch: "main",
    feature: "product",
    tasks: [task("t1", false)],
    version: 1,
  }),
};

it.live("a document edited while the hosted text is read is kept, and holds the plan", () =>
  connected({ files: withPlan }, ({ sync, fake, read, write }) =>
    Effect.gen(function* () {
      fake.add("prd", "# Launch plan\n\nTheirs.\n");
      const edit = "# Launch plan\n\nEdited during the sync.\n";
      fake.hosted.beforeRead = () => Effect.runPromise(write("prd.md", edit));
      yield* sync;
      // The trace carries the unsaved local text, so no plan goes up in this sync.
      expect(fake.hosted.uploads).toBe(0);
      const after = yield* read("prd.md");
      expect(after).toBe(edit);
    }),
  ),
);

it.live("a document edited again during its save is kept, and holds the plan", () =>
  connected({ files: withPlan }, ({ sync, fake, read, write }) =>
    Effect.gen(function* () {
      const newer = "# Launch plan\n\nEdited again during the save.\n";
      yield* write("prd.md", "# Launch plan\n\nLocal edit.\n");
      // The Worker stored the text as sent, so no replacement is tried and the file is not compared.
      fake.hosted.beforeSave = () => Effect.runPromise(write("prd.md", newer));
      const first = yield* sync;
      expect(first.prd.revision).toBe("rev_000000000002");
      expect(fake.hosted.uploads).toBe(0);
      const after = yield* read("prd.md");
      expect(after).toBe(newer);
      // The next sync saves the newer edit on top of the saved revision, then the plan goes up.
      yield* sync;
      expect(fake.hosted.saves).toEqual([
        { base: "rev_000000000001", token: "person" },
        { base: null, token: "person" },
        { base: "rev_000000000002", token: "person" },
      ]);
      expect(fake.hosted.uploads).toBe(1);
    }),
  ),
);

it.live(
  "a document that cannot be read after its save still records the save, and holds the plan",
  () =>
    connected({ files: withPlan }, ({ root, sync, fake, read, write }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = path.join(root, ".cairn", "prd.md");
        yield* write("prd.md", "# Launch plan\n\nLocal edit.\n");
        // The Worker stored the text as sent, so the file is read again to see whether it was edited.
        fake.hosted.beforeSave = () => Effect.runPromise(fs.chmod(file, 0o000));
        const first = yield* Effect.ensuring(sync, Effect.orDie(fs.chmod(file, 0o644)));
        expect(first.prd.revision).toBe("rev_000000000002");
        expect(fake.hosted.uploads).toBe(0);
        const after = yield* read("prd.md");
        expect(after).toBe("# Launch plan\n\nLocal edit.\n");
      }),
    ),
);

it.live(
  "a document edited again during a save that changed its text is kept, and holds the plan",
  () =>
    connected({ files: withPlan }, ({ sync, fake, read, write }) =>
      Effect.gen(function* () {
        const newer = "# Launch plan\n\nEdited again during the save.\n";
        yield* write("prd.md", "# Launch plan\n\nLocal edit.\n");
        fake.hosted.stored = (markdown) => markdown + "\nSection IDs added.\n";
        fake.hosted.beforeSave = () => Effect.runPromise(write("prd.md", newer));
        yield* sync;
        expect(fake.hosted.uploads).toBe(0);
        const after = yield* read("prd.md");
        expect(after).toBe(newer);
      }),
    ),
);

it.live("a save refused for a hosted spec with no current revision holds the plan", () => {
  const synced = "# Spec {#spec.spec}\n";
  const local = withPlan["spec.md"];
  return connected(
    {
      files: {
        ...withPlan,
        "spec.md": local,
        "connect.json":
          encodeJson({
            version: 1,
            origin,
            workspaceId,
            documentId,
            prd: { revision: "rev_000000000001", hash: sha256("# Launch plan\n") },
            spec: { revision: "rev_000000000002", hash: sha256(synced) },
            approvalsSeen: [],
          }) + "\n",
      },
    },
    ({ sync, fake, read }) =>
      Effect.gen(function* () {
        fake.add("spec", synced);
        // The hosted spec goes away as the save arrives, so the save is stale with no revision to merge.
        fake.hosted.beforeSave = () => {
          fake.hosted.revisions.length = 1;
          return Promise.resolve();
        };
        yield* sync;
        expect(fake.hosted.uploads).toBe(0);
        const after = yield* read("spec.md");
        expect(after).toBe(local);
      }),
  );
});

it.live("an events.jsonl or cairn.db that is a link is refused before anything is sent", () =>
  connected(
    {
      files: {
        "spec.md": "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n",
        "manifest.json": encodeJson({
          baseBranch: "main",
          feature: "product",
          tasks: [task("t1", false)],
          version: 1,
        }),
      },
    },
    ({ root, sync, fake, write }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const elsewhere = path.join(root, "other-events.jsonl");
        yield* fs.writeFileString(elsewhere, statusLine(1) + "\n");
        yield* fs.symlink(elsewhere, path.join(root, ".cairn", "events.jsonl"));
        const linkedEvents = yield* Effect.exit(sync);
        const refusedEvents = {
          message: ".cairn/events.jsonl must be a file of its own, not a link.",
        };
        expect(failureOf(linkedEvents)).toMatchObject(refusedEvents);
        expect(fake.hosted.events).toHaveLength(0);
        yield* fs.remove(path.join(root, ".cairn", "events.jsonl"));
        yield* fs.link(elsewhere, path.join(root, ".cairn", "events.jsonl"));
        const hardLinked = yield* Effect.exit(sync);
        expect(failureOf(hardLinked)).toMatchObject(refusedEvents);
        expect(fake.hosted.events).toHaveLength(0);
        yield* fs.remove(path.join(root, ".cairn", "events.jsonl"));
        yield* write("events.jsonl", "");
        const otherDb = path.join(root, "other.db");
        yield* fs.writeFileString(otherDb, "");
        yield* fs.symlink(otherDb, path.join(root, ".cairn", "cairn.db"));
        const linkedDb = yield* Effect.exit(sync);
        expect(failureOf(linkedDb)).toMatchObject({
          message: "The notes database in .cairn/ must be files of their own, not links.",
        });
        expect(fake.hosted.uploads).toBe(0);
      }),
  ),
);

it.live("a whole last event with no newline is sent, once", () =>
  connected(
    { files: { "events.jsonl": statusLine(1) + "\n" + statusLine(2) } },
    ({ sync, fake, read, write }) =>
      Effect.gen(function* () {
        yield* sync;
        expect(fake.hosted.events).toHaveLength(2);
        const before = yield* read("events.jsonl");
        yield* write("events.jsonl", before + "\r\n" + statusLine(3) + "\r\n");
        yield* sync;
        // A writer that ends lines with CRLF completes the tail without changing its ID.
        expect(fake.hosted.events).toHaveLength(3);
      }),
  ),
);

const planned = (features: string) =>
  encodeJson({ baseBranch: "main", feature: features, tasks: [task("t1", false)], version: 1 });

it.live("a manifest replaced while the trace is built waits for the next sync", () =>
  connected(
    {
      files: {
        "spec.md": "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n",
        "manifest.json": planned("product"),
      },
      manifestDuringLog: planned("renamed"),
    },
    ({ sync, fake, read }) =>
      Effect.gen(function* () {
        yield* sync;
        expect(fake.hosted.uploads).toBe(0);
        yield* sync;
        const manifest = yield* read("manifest.json");
        expect(fake.hosted.manifestHashes).toEqual([sha256(manifest)]);
      }),
  ),
);

it.live("a document that starts with a byte order mark is not taken for a local edit", () =>
  connected({}, ({ sync, fake, read }) =>
    Effect.gen(function* () {
      const marked = fake.add("prd", "\u{FEFF}# Launch plan\n\nWith a mark.\n");
      yield* sync;
      const pulled = yield* read("prd.md");
      expect(pulled).toBe("# Launch plan\n\nWith a mark.\n");
      const synced = yield* sync;
      expect(fake.hosted.saves).toHaveLength(0);
      expect(synced.prd.revision).toBe(marked.id);
    }),
  ),
);

it.live("two syncs at once in one checkout append a hosted approval once", () =>
  connected(
    {
      files: {
        "events.jsonl":
          encodeJson({ status: "running", taskId: "t1", ts: "2026-01-01T00:01:00Z", v: 1 }) + "\n",
      },
    },
    ({ sync, fake, read }) =>
      Effect.gen(function* () {
        fake.hosted.approvals.push({ task: "t1", prdRevision: "rev_000000000001", at });
        yield* Effect.all([sync, sync, sync], { concurrency: "unbounded" });
        const appended = yield* read("events.jsonl");
        expect(
          Array.filter(String.split(appended, "\n"), (line) =>
            String.includes("approved in")(line),
          ),
        ).toHaveLength(1);
        const recorded = yield* read("connect.json");
        expect(String.split(recorded, "t1@")).toHaveLength(2);
      }),
  ),
);

it.live("a document is replaced only while it holds what the sync read", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const file = path.join(root, "prd.md");
    yield* fs.writeFileString(file, "read\n");
    const replaced = yield* replaceIfUnchanged(file, Option.some("read\n"), "hosted\n");
    const afterReplace = yield* fs.readFileString(file);
    expect([replaced, afterReplace]).toEqual([true, "hosted\n"]);

    yield* fs.writeFileString(file, "edited during the sync\n");
    const refused = yield* replaceIfUnchanged(file, Option.some("hosted\n"), "newer hosted\n");
    const kept = yield* fs.readFileString(file);
    expect([refused, kept]).toEqual([false, "edited during the sync\n"]);

    const absent = path.join(root, "spec.md");
    const created = yield* replaceIfUnchanged(absent, Option.none(), "spec\n");
    const removed = path.join(root, "gone.md");
    const notCreated = yield* replaceIfUnchanged(removed, Option.some("was here\n"), "hosted\n");
    const exists = yield* fs.exists(removed);
    expect([created, notCreated, exists]).toEqual([true, false, false]);
    const left = yield* fs.readDirectory(root);
    expect(Array.sort(left, Order.String)).toEqual(["prd.md", "spec.md"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a checkout that is not connected says so", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const root = yield* fs.makeTempDirectoryScoped();
    const result = yield* Effect.exit(
      syncOnce().pipe(
        hostedTransport,
        Effect.provide(
          Layer.mergeAll(
            MainCheckout.fixed(root),
            Git.memory("main"),
            ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOME: home })),
          ),
        ),
      ),
    );
    expect(failureOf(result)).toMatchObject({
      message: "Run prd connect <address> in this repository first.",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
