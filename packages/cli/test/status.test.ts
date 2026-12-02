import { Manifest, Sha, SpecSectionId, TaskId } from "@prddd/contract";
import { traceOf } from "@prddd/core/trace";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Layer,
  Path,
  Record,
  Schema,
  String,
  Struct,
} from "effect";

import {
  refreshSnapshot,
  snapshotText,
  status,
  statusCommand,
  statusLines,
} from "../src/commands/status.ts";
import { stackLines } from "../src/print-stack.ts";
import { Git, GitHistory } from "../src/git.ts";
import { traceInputsHash } from "../src/api.ts";
import { loadTrace, loadTraceInput, NoteUnreadable } from "../src/load-trace.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { migrations, sqliteClient, TraceStore } from "../src/trace-store.ts";
import { vi } from "vitest";
import { SqlClient } from "effect/sql";
import { SqlError } from "effect/sql/SqlError";
import { Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const PRD = "# Product {#prd.product}\n\n## Store {#prd.store}\n";
const SPEC = "# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: `prd.store`\n";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeWide = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown, { space: 4 }));
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));
const section = Schema.decodeSync(SpecSectionId)("spec.store");
const taskId = Schema.decodeSync(TaskId);

const taskOf = (number: number, parent: string | null, dependsOn: ReadonlyArray<string>) => ({
  branch: `plan/0${number}-task`,
  commits: [],
  dependsOn,
  files: ["src/store.ts"],
  humanGate: { reasons: number === 1 ? ["tag:human"] : [], required: number === 1 },
  id: `t${number}`,
  model: "sonnet",
  parent,
  prdSections: ["prd.store"],
  reasoning: "high",
  sessions: [],
  specSections: ["spec.store"],
  status: "pending",
  title: `Title of t${number}`,
  worktree: null,
});

/** t1 with t2 on top of it, and t3 in a stack of its own that waits for t2. */
const MANIFEST = {
  baseBranch: "main",
  feature: "product",
  tasks: [taskOf(1, null, []), taskOf(2, "t1", ["t1"]), taskOf(3, null, ["t2"])],
  version: 1,
};

/** A fresh main checkout whose `.cairn/` holds the plan and `manifest`, run on an in-memory Git. */
const inCheckout = <A, E>(
  manifest: string,
  extra: Record<string, string>,
  body: (
    root: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Git | GitHistory | MainCheckout>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"), { recursive: true });
      yield* Effect.forEach(
        Record.toEntries({ ...extra, "manifest.json": manifest, "prd.md": PRD, "spec.md": SPEC }),
        ([name, content]) => fs.writeFileString(path.join(root, ".cairn", name), content),
      );
      return yield* body(root).pipe(
        Effect.provide(Layer.mergeAll(MainCheckout.fixed(root), Git.memory())),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer));

const manifestFile = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.readFileString(path.join(root, ".cairn", "manifest.json"));
  });

const traceNow = Effect.map(loadTraceInput, traceOf);

/** t1's branch with one commit carrying its trailer. */
const commitT1 = Effect.gen(function* () {
  const history = yield* GitHistory;
  yield* history.branch("plan/01-task", "main");
  return yield* history.commit("plan/01-task", {
    files: ["src/store.ts"],
    sections: [section],
    session: null,
    subject: "Add the store",
    taskId: taskId("t1"),
  });
});

/** t1's commit squashed onto main, so the base branch reaches it and the task lands. */
const landT1 = Effect.gen(function* () {
  const history = yield* GitHistory;
  yield* commitT1;
  return yield* history.squash("plan/01-task", "main", {
    sections: [section],
    session: null,
    subject: "Add the store",
    taskId: taskId("t1"),
  });
});

it.effect(
  "prints each stack as a tree with branch, model and gate, and whether each task can start or what it waits on",
  () =>
    inCheckout(encodeJson(MANIFEST), {}, () =>
      Effect.gen(function* () {
        const trace = yield* traceNow;
        expect(statusLines(trace)).toEqual([
          "Stack 1",
          "  t1  pending  Title of t1  plan/01-task  sonnet/high  GATE  can start",
          "    t2  pending  Title of t2  plan/02-task  sonnet/high  waits on t1",
          "Stack 2",
          "  t3  pending  Title of t3  plan/03-task  sonnet/high  waits on t2",
        ]);
      }),
    ),
);

it.effect(
  "numbers the stacks 1, 2 in the order it prints them, as the dry run does, whatever their roots' ids",
  () => {
    const manifest = Struct.assign(MANIFEST, { tasks: [taskOf(3, null, []), taskOf(1, null, [])] });
    return inCheckout(encodeJson(manifest), {}, () =>
      Effect.gen(function* () {
        const trace = yield* traceNow;
        const lines = statusLines(trace);
        expect(lines).toEqual([
          "Stack 1",
          "  t3  pending  Title of t3  plan/03-task  sonnet/high  can start",
          "Stack 2",
          "  t1  pending  Title of t1  plan/01-task  sonnet/high  GATE  can start",
          // Both stacks change src/store.ts. The schedule numbers them by root id, t1's first;
          // status names each by the number it prints.
          "land stack 2 before stack 1 (shares src/store.ts)",
        ]);
        const isHeader = String.startsWith("Stack ");
        expect(Array.filter(lines, isHeader)).toEqual(
          Array.filter(stackLines(decodeManifest(encodeJson(manifest)).tasks), isHeader),
        );
      }),
    );
  },
);

it.effect("marks a task gated by a commit that touches a gated path, as the Trace says", () =>
  inCheckout(encodeJson({ ...MANIFEST, tasks: [taskOf(2, null, [])] }), {}, () =>
    Effect.gen(function* () {
      const history = yield* GitHistory;
      yield* history.branch("plan/02-task", "main");
      yield* history.commit("plan/02-task", {
        files: ["db/migrations/0001.sql"],
        sections: [section],
        session: null,
        subject: "Migrate",
        taskId: taskId("t2"),
      });
      const trace = yield* traceNow;
      expect(trace.tasks[0]?.gate.required).toBe(true);
      expect(statusLines(trace)).toContain(
        "  t2  pending  Title of t2  plan/02-task  sonnet/high  GATE  can start",
      );
    }),
  ),
);

it.effect(
  "once a task's only unfinished dependency lands, the next read says it can start (prd.relations.index#v2)",
  () =>
    inCheckout(
      encodeJson({ ...MANIFEST, tasks: [taskOf(1, null, []), taskOf(2, null, ["t1"])] }),
      {},
      () =>
        Effect.gen(function* () {
          yield* landT1;
          const trace = yield* traceNow;
          expect(statusLines(trace)).toContain(
            "  t2  pending  Title of t2  plan/02-task  sonnet/high  can start",
          );
        }),
    ),
);

it.effect("lists the warnings after the stacks", () =>
  inCheckout(encodeJson(MANIFEST), {}, () =>
    Effect.gen(function* () {
      const history = yield* GitHistory;
      yield* history.branch("plan/01-task", "main");
      yield* history.commit("plan/01-task", {
        files: ["src/store.ts"],
        sections: [],
        session: null,
        subject: "No trailers",
        taskId: null,
      });
      const trace = yield* traceNow;
      const lines = statusLines(trace);
      expect(Array.last(lines)).toMatchObject({ value: expect.stringMatching(/^warning: /u) });
    }),
  ),
);

it.effect(
  "refreshes status and commits in manifest.json when git says they changed, and then stops writing",
  () =>
    inCheckout(encodeJson(MANIFEST), {}, (root) =>
      Effect.gen(function* () {
        yield* landT1;
        const before = yield* traceNow;
        yield* status({ json: false });
        const text = yield* manifestFile(root);
        const written = decodeManifest(text);
        const [first] = written.tasks;
        expect(first.status).toBe("landed");
        expect(first.commits).toEqual(Array.map(before.tasks[0]?.commits ?? [], ({ sha }) => sha));
        expect(Array.length(first.commits)).toBeGreaterThan(0);
        const inputs = yield* loadTraceInput;
        const tasks = traceOf(inputs).tasks;
        const again = yield* refreshSnapshot(inputs.manifest, tasks);
        expect(again).toBe(false);
      }),
    ),
);

it.effect("writes a task's commits to manifest.json oldest first", () =>
  inCheckout(encodeJson(MANIFEST), {}, (root) =>
    Effect.gen(function* () {
      const history = yield* GitHistory;
      const older = yield* commitT1;
      const newer = yield* history.commit("plan/01-task", {
        files: ["src/store.ts"],
        sections: [section],
        session: null,
        subject: "Index the store",
        taskId: taskId("t1"),
      });
      yield* status({ json: false });
      const text = yield* manifestFile(root);
      const [first] = decodeManifest(text).tasks;
      expect(first.commits).toEqual([older, newer]);
    }),
  ),
);

it.effect(
  "keeps a recorded commit with no trailer while main reaches it, and drops one git does not have",
  () =>
    inCheckout(encodeJson(MANIFEST), {}, (root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const history = yield* GitHistory;
        const sha = yield* history.commit("main", {
          files: ["src/store.ts"],
          sections: [],
          session: null,
          subject: "Before trailers",
          taskId: null,
        });
        const gone = String.repeat(40)("f");
        yield* fs.writeFileString(
          path.join(root, ".cairn", "manifest.json"),
          encodeJson({
            ...MANIFEST,
            tasks: [
              taskOf(1, null, []),
              taskOf(2, "t1", ["t1"]),
              { ...taskOf(3, null, ["t2"]), commits: [sha, gone] },
            ],
          }),
        );
        yield* status({ json: false });
        const text = yield* manifestFile(root);
        const third = decodeManifest(text).tasks[2];
        expect(third?.commits).toEqual([sha]);
        expect(third?.status).toBe("landed");
      }),
    ),
);

it.effect("does not write status derived from a manifest that has changed since", () =>
  inCheckout(encodeJson(MANIFEST), {}, (root) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* landT1;
      const inputs = yield* loadTraceInput;
      const tasks = traceOf(inputs).tasks;
      // Another writer, such as a newer refresh or a plan, published its manifest since.
      const newer = encodeJson(Struct.assign(MANIFEST, { feature: "newer" }));
      yield* fs.writeFileString(path.join(root, ".cairn", "manifest.json"), newer);
      const wrote = yield* refreshSnapshot(inputs.manifest, tasks);
      expect(wrote).toBe(false);
      const after = yield* manifestFile(root);
      expect(after).toBe(newer);
    }),
  ),
);

it.effect("keeps a manifest.json published between the refresh's read and its rename", () =>
  inCheckout(encodeJson(MANIFEST), {}, (root) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(root, ".cairn", "manifest.json");
      const newer = encodeJson(Struct.assign(MANIFEST, { feature: "newer" }));
      yield* landT1;
      const inputs = yield* loadTraceInput;
      const tasks = traceOf(inputs).tasks;
      // The other writer lands after the refresh read the manifest and staged its own copy.
      const racing = Struct.assign(fs, {
        stat: (at: string) =>
          at === file
            ? fs.writeFileString(file, newer).pipe(Effect.andThen(fs.stat(at)))
            : fs.stat(at),
      });
      yield* refreshSnapshot(inputs.manifest, tasks).pipe(
        Effect.provideService(FileSystem.FileSystem, racing),
      );
      const after = yield* manifestFile(root);
      expect(after).toBe(newer);
    }),
  ),
);

it.effect("refreshes the status when only an event changed it", () =>
  inCheckout(
    encodeJson(MANIFEST),
    {
      "events.jsonl": `${encodeJson({ status: "running", taskId: "t3", ts: "2026-01-01T00:00:00Z" })}\n`,
    },
    (root) =>
      Effect.gen(function* () {
        yield* status({ json: false });
        const text = yield* manifestFile(root);
        const written = decodeManifest(text);
        expect(Array.map(written.tasks, ({ status: at }) => at)).toEqual([
          "pending",
          "pending",
          "running",
        ]);
      }),
  ),
);

it.effect("leaves manifest.json alone when it already matches", () =>
  inCheckout(`${encodeWide(MANIFEST)}\n`, {}, (root) =>
    Effect.gen(function* () {
      const before = yield* manifestFile(root);
      yield* status({ json: false });
      const after = yield* manifestFile(root);
      expect(after).toBe(before);
    }),
  ),
);

it.effect("rejects conflicting status flags before reading the manifest or opening SQLite", () =>
  inCheckout("invalid manifest", {}, (root) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const error = yield* Effect.flip(status({ json: true, task: "t99" }));
      expect(error.message).toContain("Choose --task");
      const created = yield* fs.exists(path.join(root, ".cairn", "cairn.db"));
      expect(created).toBe(false);
    }),
  ),
);

it.effect("--json returns the Trace loadTrace builds", () =>
  inCheckout(encodeJson(MANIFEST), {}, () =>
    Effect.gen(function* () {
      const printed = yield* status({ json: true });
      const loaded = yield* loadTrace;
      expect(printed).toEqual(loaded);
    }),
  ),
);

it.effect("--json carries the notes in cairn.db, as the server's Trace does", () =>
  inCheckout(encodeJson(MANIFEST), {}, () =>
    Effect.gen(function* () {
      const note = yield* Effect.flatMap(TraceStore, (store) =>
        store.addNote({
          anchor: "/task/t1",
          author: "agent:t1",
          body: "Check the empty case.",
          kind: "review",
          label: null,
          resolvedAt: null,
          session: null,
          status: "open",
          task: TaskId.make("t1"),
        }),
      ).pipe(Effect.provide(TraceStore.layer));
      const printed = yield* status({ json: true });
      expect(printed.notes).toEqual([note]);
    }),
  ),
);

it.effect("the tree does not open cairn.db, so one that cannot be read does not stop it", () =>
  inCheckout(encodeJson(MANIFEST), { "cairn.db": "not a database" }, () =>
    Effect.gen(function* () {
      const trace = yield* status({ json: false });
      const json = yield* Effect.flip(status({ json: true }));
      expect(Array.length(trace.tasks)).toBe(Array.length(MANIFEST.tasks));
      expect(json).toBeInstanceOf(SqlError);
    }),
  ),
);

/** Stores a note row in the checkout's `cairn.db` whose id is not a `NoteId`, so it does not decode. */
const storeBadNote = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    yield* SqlClient.SqlClient.use(
      (sql) => sql`insert into notes (id, kind, author, body, status, anchor, at)
        values ('bogus', 'note', 'agent:test', 'A note', 'open', '/task/t1', '2026-11-29T00:00:00Z')`,
    ).pipe(
      Effect.provide(
        migrations.pipe(Layer.provideMerge(sqliteClient(path.join(root, ".cairn", "cairn.db")))),
      ),
    );
  });

it.effect("--json fails with NoteUnreadable on a note row that does not decode", () =>
  inCheckout(encodeJson(MANIFEST), {}, (root) =>
    Effect.gen(function* () {
      yield* storeBadNote(root);
      const error = yield* Effect.flip(status({ json: true }));
      expect(error).toBeInstanceOf(NoteUnreadable);
      expect(error.message).toContain('["id"]');
    }),
  ),
);

it.effect("prd status --json fails with the note-unreadable code on a bad note row", () =>
  inCheckout(encodeJson(MANIFEST), {}, (root) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* Effect.forEach(
        [
          ["init", "--quiet", "--initial-branch=main"],
          [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "First commit",
          ],
        ],
        (args) => spawner.string(ChildProcess.make("git", args, { cwd: root })),
        { discard: true },
      );
      yield* storeBadNote(root);
      const error = yield* Effect.flip(
        Command.runWith(statusCommand, { version: "test" })(["--json"]),
      );
      expect(error).toMatchObject({ _tag: "CliFailure", code: "note-unreadable" });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

it.effect("the inputs' hash is stable until a commit changes them", () =>
  inCheckout(encodeJson(MANIFEST), {}, () =>
    Effect.gen(function* () {
      const first = yield* loadTraceInput;
      const second = yield* loadTraceInput;
      yield* commitT1;
      const third = yield* loadTraceInput;
      const before = traceInputsHash(first);
      const same = traceInputsHash(second);
      const after = traceInputsHash(third);
      expect(same).toBe(before);
      expect(after).not.toBe(before);
    }),
  ),
);

it("keeps key order and prints arrays that fit on one line, wrapping the ones that do not", () => {
  const long = Array.makeBy(4, (at) => `packages/cli/src/a-long-file-name-${at}.ts`);
  const raw = encodeJson({
    tasks: [{ id: "t1", files: long, status: "pending", commits: [] }],
    version: 1,
  });
  const sha = Schema.decodeSync(Sha)(String.repeat(40)("a"));
  const [task] = decodeManifest(encodeJson({ ...MANIFEST, tasks: [taskOf(1, null, [])] })).tasks;
  const text = snapshotText(raw, [
    {
      ...task,
      attempts: [],
      usageEvents: [],
      terminal: false,
      commits: [{ files: [], parents: [], sections: [], session: null, sha, subject: "s" }],
      events: [],
      gate: { reasons: [], required: false },
      statements: [],
      status: "done",
      waiting: false,
      canStart: false,
      waitsOn: [],
      waitedOnBy: [],
    },
  ]);
  expect(text).toBe(
    Array.join(
      [
        "{",
        '  "tasks": [',
        "    {",
        '      "id": "t1",',
        '      "files": [',
        '        "packages/cli/src/a-long-file-name-0.ts",',
        '        "packages/cli/src/a-long-file-name-1.ts",',
        '        "packages/cli/src/a-long-file-name-2.ts",',
        '        "packages/cli/src/a-long-file-name-3.ts"',
        "      ],",
        '      "status": "done",',
        `      "commits": ["${sha}"]`,
        "    }",
        "  ],",
        '  "version": 1',
        "}",
        "",
      ],
      "\n",
    ),
  );
});

it.effect("prints just the chosen task and its done-when statements", () =>
  inCheckout(encodeJson(MANIFEST), {}, (root) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(root, ".cairn", "prd.md"),
        PRD + "\nDone when:\n\n- The store persists. {#prd.store#v1}\n",
      );
      const printed = vi.fn<(...args: ReadonlyArray<unknown>) => void>();
      const base = yield* Console.Console;
      yield* status({ json: false, task: "t2" }).pipe(
        Effect.provideService(Console.Console, Struct.assign(base, { log: printed })),
      );
      expect(printed.mock.calls).toEqual([
        [expect.stringContaining("t2  pending  Title of t2")],
        ["Done when:\n- The store persists."],
      ]);
      const error = yield* Effect.flip(status({ json: false, task: "missing" }));
      expect(error.message).toContain("missing is not a task");
    }),
  ),
);
