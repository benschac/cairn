import { expect, it } from "@effect/vitest";
import { Array, Effect, FileSystem, Option, Path, Schema, Stream } from "effect";
import { defaultConfig, operations } from "@prddd/contract";
import { JUDGING_SKIPPED } from "../src/commands/plan.ts";
import { TYPESAFE_API_KEY } from "../src/models.ts";
import { sandbox, withPlatform } from "./equivalence.ts";

import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { rawMcp } from "./fixtures/raw-mcp.ts";

/** The variables the judge reads its key from: TypeSafe's, and the default config's gateway token. */
const JUDGE_KEYS = Array.prepend(
  Option.toArray(Option.fromUndefinedOr(defaultConfig.judge.gatewayTokenEnv)),
  TYPESAFE_API_KEY,
);

Array.forEach(["eof", "SIGTERM", "SIGINT"] as const, (end) => {
  it.live(
    `a negotiated MCP connection exits zero on ${end}`,
    () =>
      Effect.gen(function* () {
        const repo = yield* sandbox;
        const { call, child, exited } = yield* rawMcp(
          repo.root,
          {},
          end === "SIGTERM" ? ["--log-level", "debug"] : [],
        );
        const result = yield* call(2, "tools/call", {
          name: "init",
          arguments: { agentFiles: false },
        });
        const legacy = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            content: Schema.Tuple([
              Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
            ]),
          }),
        )(result);
        expect(legacy.content[0].text).toContain(".cairn/prd.md");
        if (end === "eof") child.stdin.end();
        else child.kill(end);
        const observed = yield* Effect.promise(() => exited);
        expect(observed).toEqual([0, null]);
      }).pipe(Effect.scoped, withPlatform),
    30_000,
  );
});

it.live(
  "an invalid MCP checkout reports its recovery hint only on stderr",
  () =>
    Effect.gen(function* () {
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const executable = yield* (yield* Path.Path).fromFileUrl(
        new URL("../src/main.ts", import.meta.url),
      );
      const child = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(
        ChildProcess.make(process.execPath, [executable, "mcp", "--repo", directory]),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect(stdout).toBe("");
      expect(stderr).toContain("Run the command in a git checkout.");
      expect(code).toBe(1);
    }).pipe(Effect.scoped, withPlatform),
  30_000,
);

/**
 * A 2025-03-26 result: that protocol has no structured content, so its one text block is the whole
 * result, and it decodes as the operation's output, which a summary line never does.
 */
const legacyResultOf = <S extends Schema.Top>(output: S) =>
  Schema.Struct({
    content: Schema.Tuple([
      Schema.Struct({ type: Schema.Literal("text"), text: Schema.fromJsonString(output) }),
    ]),
  });

it.live(
  "a 2025-03-26 client gets the complete lint and status results as JSON text",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      yield* repo.seed("# Store {#prd.store}\n", "# Store {#spec.store}\n", true);
      const { call, child, exited } = yield* rawMcp(repo.root);
      const lint = yield* call(2, "tools/call", { name: "lint", arguments: {} });
      const status = yield* call(3, "tools/call", { name: "status", arguments: { task: null } });
      const linted = yield* Schema.decodeUnknownEffect(legacyResultOf(operations.lint.output))(
        lint,
      );
      const reported = yield* Schema.decodeUnknownEffect(legacyResultOf(operations.status.output))(
        status,
      );
      expect(linted.content[0].text.errors).toBeGreaterThanOrEqual(0);
      expect(Array.map(reported.content[0].text.trace.tasks, ({ id }) => id)).toEqual(["t1"]);
      child.stdin.end();
      const observed = yield* Effect.promise(() => exited);
      expect(observed).toEqual([0, null]);
    }).pipe(Effect.scoped, withPlatform),
  30_000,
);

it.live(
  "a 2025-03-26 client gets the judge's JSON and, when judging was skipped, the notice",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      yield* repo.seed("# Store {#prd.store}\n", "# Store {#spec.store}\n", true);
      // Judging is unavailable whatever the shell running the tests has set.
      const { call, child, exited } = yield* rawMcp(repo.root, {}, [], JUDGE_KEYS);
      const judged = yield* call(2, "tools/call", {
        name: "judge",
        arguments: { fresh: false, strict: false },
      });
      // The first block stays parseable; the second tells a skipped review from a clean one.
      const result = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          content: Schema.Tuple([
            Schema.Struct({
              type: Schema.Literal("text"),
              text: Schema.fromJsonString(operations.judge.output),
            }),
            Schema.Struct({ type: Schema.Literal("text"), text: Schema.Literal(JUDGING_SKIPPED) }),
          ]),
        }),
      )(judged);
      expect(result.content[0].text).toEqual({ judgments: [], flags: 0 });
      child.stdin.end();
      const observed = yield* Effect.promise(() => exited);
      expect(observed).toEqual([0, null]);
    }).pipe(Effect.scoped, withPlatform),
  30_000,
);
