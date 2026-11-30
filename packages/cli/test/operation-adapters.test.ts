import { Trace } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Layer, Option, Result, Schema } from "effect";
import { TestConsole } from "effect/testing";
import { initOperation } from "../src/operations/init.ts";
import { idsOperation } from "../src/operations/ids.ts";
import { lintOperation } from "../src/operations/lint.ts";
import { statusOperation } from "../src/operations/status.ts";
import { runOperation } from "../src/operations/run.ts";
import { layer as gitLayer } from "../src/git-live.ts";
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

it.effect("init through CLI and JSON writes the same files and refuses a repeat", () =>
  Effect.gen(function* () {
    const cli = yield* sandbox;
    const api = yield* sandbox;
    yield* cliLeg(["init"]).pipe(Effect.provide(cli.checkout));
    const invoke = runOperation(initOperation, json("{}")).pipe(Effect.provide(api.checkout));
    const result = yield* invoke;
    expect(result.created).toContain(".cairn/prd.md");
    yield* sameWorkspace(cli, api);
    const cliError = yield* Effect.flip(cliLeg(["init"]).pipe(Effect.provide(cli.checkout)));
    const apiError = yield* Effect.flip(invoke);
    expect(cliError).toMatchObject({ code: apiError.code, field: apiError.field });
    expect(apiError.code).toBe("already-initialized");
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
      yield* cliLeg(["ids"]).pipe(Effect.provide(cli.checkout));
      yield* runOperation(idsOperation, json('{"check":false}')).pipe(Effect.provide(api.checkout));
      yield* sameWorkspace(cli, api);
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
    expect(json(printed)).toEqual(Schema.encodeSync(Trace)(result.trace));
    const cliError = yield* Effect.flip(
      cliLeg(["status", "unknown"]).pipe(Effect.provide(cli.checkout)),
    );
    const apiError = yield* Effect.flip(invoke('{"task":"unknown"}'));
    expect(cliError).toMatchObject({ code: apiError.code, field: apiError.field });
    expect(apiError.code).toBe("unknown-task");
    yield* sameWorkspace(cli, api);
  }).pipe(withPlatform),
);
