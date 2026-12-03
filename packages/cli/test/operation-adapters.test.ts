import { Manifest, TaskId, TraceShared } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Result,
  Schema,
  String,
  Struct,
} from "effect";
import { SqlClient } from "effect/sql";
import { TestConsole } from "effect/testing";
import { initOperation } from "../src/operations/init.ts";
import { idsOperation } from "../src/operations/ids.ts";
import { lintOperation } from "../src/operations/lint.ts";
import { statusOperation } from "../src/operations/status.ts";
import { runOperation } from "../src/operations/run.ts";
import { layer as gitLayer } from "../src/git-live.ts";
import { sqliteClient } from "../src/trace-store.ts";
import { cliLeg, sandbox, withPlatform } from "./equivalence.ts";

const json = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const clean = [
  "# Store {#prd.store}\n",
  "# Store {#spec.store}\n\n- Implements: `prd.store`\n",
] as const;

const sameWorkspace = Effect.fn("sameWorkspace")(function* (
  cli: Effect.Success<typeof sandbox>,
  api: Effect.Success<typeof sandbox>,
) {
  const [actual, expected] = yield* Effect.all([cli.snapshot, api.snapshot]);
  expect(actual).toEqual(expected);
});

/** The two agent files of a sandbox, read from its checkout. */
const agentFilesOfBox = (box: Effect.Success<typeof sandbox>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* Effect.forEach([".claude/skills/cairn/SKILL.md", "AGENTS.md"], (file) =>
      fs.readFileString(path.join(box.root, file)),
    );
  });

const sameAgentFiles = Effect.fn("sameAgentFiles")(function* (
  cli: Effect.Success<typeof sandbox>,
  api: Effect.Success<typeof sandbox>,
) {
  const [actual, expected] = yield* Effect.all([agentFilesOfBox(cli), agentFilesOfBox(api)]);
  expect(actual).toEqual(expected);
});

/** The text of `.cairn/prd.md` in a sandbox. */
const prdOf = (box: Effect.Success<typeof sandbox>) =>
  Effect.map(
    box.snapshot,
    (files) => Option.getOrThrow(Array.findFirst(files, ([name]) => name === "prd.md"))[1],
  );

it.effect("init through CLI and JSON writes the same files and refuses a repeat", () =>
  Effect.gen(function* () {
    const cli = yield* sandbox;
    const api = yield* sandbox;
    yield* cliLeg(["init", "--agent-files"]).pipe(Effect.provide(cli.checkout));
    const invoke = (agentFiles: boolean) =>
      runOperation(initOperation, json(`{"agentFiles":${agentFiles}}`)).pipe(
        Effect.provide(api.checkout),
      );
    const result = yield* invoke(true);
    expect(result.created).toContain(".cairn/prd.md");
    expect(result.agentFiles).toEqual([
      { path: ".claude/skills/cairn/SKILL.md", change: "created" },
      { path: "AGENTS.md", change: "created" },
    ]);
    yield* sameWorkspace(cli, api);
    yield* sameAgentFiles(cli, api);
    const cliError = yield* Effect.flip(
      cliLeg(["init", "--no-agent-files"]).pipe(Effect.provide(cli.checkout)),
    );
    const apiError = yield* Effect.flip(invoke(false));
    expect(cliError).toMatchObject({ code: apiError.code, field: apiError.field });
    expect(apiError.code).toBe("already-initialized");
  }).pipe(withPlatform),
);

it.effect(
  "init again through CLI and JSON refreshes the agent files and leaves .cairn/ alone",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cli = yield* sandbox;
      const api = yield* sandbox;
      yield* cliLeg(["init"]).pipe(Effect.provide(cli.checkout));
      yield* runOperation(initOperation, { agentFiles: true }).pipe(Effect.provide(api.checkout));
      yield* Effect.forEach([cli, api], (box) =>
        fs.writeFileString(
          path.join(box.root, ".claude/skills/cairn/SKILL.md"),
          "an older skill\n",
        ),
      );
      const [before, ...rest] = yield* Effect.all([cli.snapshot, api.snapshot]);
      yield* cliLeg(["init"]).pipe(Effect.provide(cli.checkout));
      const refreshed = yield* runOperation(initOperation, { agentFiles: true }).pipe(
        Effect.provide(api.checkout),
      );
      expect(refreshed.created).toEqual([]);
      expect(refreshed.agentFiles).toEqual([
        { path: ".claude/skills/cairn/SKILL.md", change: "updated" },
        { path: "AGENTS.md", change: "unchanged" },
      ]);
      const [after] = yield* Effect.all([cli.snapshot, api.snapshot]);
      expect(after).toEqual(before);
      expect(rest).toEqual([before]);
      yield* sameWorkspace(cli, api);
      yield* sameAgentFiles(cli, api);
    }).pipe(withPlatform),
);

it.effect(
  "ids reports exact file locations in check mode and writes the same statement IDs as the CLI",
  () =>
    Effect.gen(function* () {
      const cli = yield* sandbox;
      const api = yield* sandbox;
      const seed = "# Store\n\nDone when:\n\n- It persists.\n\nSee {#prd.store}\n";
      yield* cli.seed(seed, clean[1]);
      yield* api.seed(seed, clean[1]);
      yield* Effect.flip(cliLeg(["ids", "--check"]).pipe(Effect.provide(cli.checkout)));
      const check = yield* runOperation(idsOperation, json('{"check":true}')).pipe(
        Effect.provide(api.checkout),
      );
      expect(check.added).toEqual([
        { file: ".cairn/prd.md", id: "prd.store", line: 1 },
        { file: ".cairn/prd.md", id: "prd.store#v1", line: 5 },
      ]);
      expect(check.missing).toBe(2);
      yield* sameWorkspace(cli, api);
      const checked = yield* prdOf(api);
      expect(checked).toBe(seed);
      yield* cliLeg(["ids"]).pipe(Effect.provide(cli.checkout));
      yield* runOperation(idsOperation, json('{"check":false}')).pipe(Effect.provide(api.checkout));
      yield* sameWorkspace(cli, api);
      const written = yield* prdOf(api);
      expect(written).toContain("# Store {#prd.store}");
      expect(written).toContain("{#prd.store#v1}");
    }).pipe(withPlatform),
);

it.effect(
  "lint returns findings as data and the CLI exits unsuccessfully for an uncovered requirement",
  () =>
    Effect.gen(function* () {
      yield* Effect.forEach([clean[0], `${clean[0]}\n## Orphan {#prd.orphan}\n`], (prd) =>
        Effect.gen(function* () {
          const cli = yield* sandbox;
          const api = yield* sandbox;
          yield* cli.seed(prd, clean[1]);
          yield* api.seed(prd, clean[1]);
          const call = yield* cliLeg(["lint"]).pipe(Effect.provide(cli.checkout), Effect.result);
          const report = yield* runOperation(lintOperation, json("{}")).pipe(
            Effect.provide(api.checkout),
          );
          expect(Result.isFailure(call)).toBe(report.errors > 0);
          expect(report.errors > 0).toBe(prd !== clean[0]);
          yield* sameWorkspace(cli, api);
        }),
      );
    }).pipe(withPlatform),
);

it.effect("status --task t1 still refreshes the other tasks in manifest.json", () =>
  Effect.gen(function* () {
    const cli = yield* sandbox;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* cli.seed(...clean, true);
    const file = path.join(cli.root, ".cairn", "manifest.json");
    const manifest = yield* Effect.flatMap(
      fs.readFileString(file),
      Schema.decodeEffect(Schema.fromJsonString(Manifest)),
    );
    const t1 = Option.getOrThrow(Array.head(manifest.tasks));
    const t2 = Struct.assign(t1, { id: TaskId.make("t2"), branch: "plan/02-task" });
    const twoTasks = yield* Schema.encodeEffect(Schema.fromJsonString(Manifest))(
      Struct.assign(manifest, { tasks: Array.make(t1, t2) }),
    );
    yield* fs.writeFileString(file, twoTasks);
    const event = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
      status: "running",
      taskId: "t2",
      ts: "2026-01-01T00:00:00Z",
    });
    yield* fs.writeFileString(path.join(cli.root, ".cairn", "events.jsonl"), `${event}\n`);
    yield* cliLeg(["status", "--task", "t1"]).pipe(Effect.provide(cli.checkout));
    const written = yield* Effect.flatMap(
      fs.readFileString(file),
      Schema.decodeEffect(Schema.fromJsonString(Manifest)),
    );
    expect(Array.map(written.tasks, (task) => [task.id, task.status])).toEqual([
      ["t1", "pending"],
      ["t2", "running"],
    ]);
  }).pipe(withPlatform),
);

/** The warning lines printed after the first `from` lines. */
const warningsSince = (from: number) =>
  Effect.map(TestConsole.logLines, (lines) =>
    Array.filter(
      Array.drop(lines, from),
      (line) => Predicate.isString(line) && String.startsWith("warning:")(line),
    ),
  );

it.effect(
  "status --task prints the interrupted operations it reports, and an unknown task reports none",
  () =>
    Effect.gen(function* () {
      const cli = yield* sandbox;
      yield* cli.seed(...clean, true);
      const status = (args: ReadonlyArray<string>) =>
        cliLeg(Array.prepend(args, "status")).pipe(Effect.provide(cli.checkout));
      yield* status(["--json"]);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO operations(id,name,started_at,owner_pid) VALUES ('killed','ids','2026-11-29',2147483647)`;
      }).pipe(Effect.provide(sqliteClient(`${cli.root}/.cairn/cairn.db`)));
      const printed = Effect.map(TestConsole.logLines, Array.length);
      yield* Effect.flip(status(["--task", "t9"]));
      const before = yield* printed;
      yield* status(["--task", "t1"]);
      const shown = yield* warningsSince(before);
      expect(shown).toEqual(["warning: ids was interrupted. Changed files: none."]);
      const after = yield* printed;
      yield* status([]);
      const again = yield* warningsSince(after);
      expect(again).toEqual([]);
    }).pipe(withPlatform),
);

it.effect(
  "status --task in a checkout with no .cairn reports not-initialized, as status does",
  () =>
    Effect.gen(function* () {
      const cli = yield* sandbox;
      const error = yield* Effect.flip(
        cliLeg(["status", "--task", "t1"]).pipe(Effect.provide(cli.checkout)),
      );
      expect(error).toMatchObject({ code: "not-initialized" });
    }).pipe(withPlatform),
);

it.effect("status shares its trace and unknown-task error across CLI and JSON", () =>
  Effect.gen(function* () {
    const cli = yield* sandbox;
    const api = yield* sandbox;
    yield* cli.seed(...clean, true);
    yield* api.seed(...clean, true);
    yield* cliLeg(["status", "--json"]).pipe(Effect.provide(cli.checkout));
    const invoke = (input: string) =>
      runOperation(statusOperation, json(input)).pipe(
        Effect.provide(Layer.merge(gitLayer(api.root), api.checkout)),
      );
    const result = yield* invoke('{"task":null}');
    const lines = yield* TestConsole.logLines;
    const printed = Option.getOrThrow(Array.last(lines));
    expect(json(printed)).toEqual(Schema.encodeSync(TraceShared)(result.trace));
    const cliError = yield* Effect.flip(
      cliLeg(["status", "unknown"]).pipe(Effect.provide(cli.checkout)),
    );
    const apiError = yield* Effect.flip(invoke('{"task":"unknown"}'));
    expect(cliError).toMatchObject({ code: apiError.code, field: apiError.field });
    expect(apiError.code).toBe("unknown-task");
    yield* sameWorkspace(cli, api);
  }).pipe(withPlatform),
);
