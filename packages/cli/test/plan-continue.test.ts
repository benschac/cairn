import { TerminalCapabilities } from "effect/cli";
import { draftWarning } from "../src/ask-statements.ts";
import { scriptedTerminal } from "./fixtures/scripted-terminal.ts";
import { delimiter } from "node:path";
import { expect, it } from "@effect/vitest";
import { Manifest, OperationError, PlanResult } from "@prddd/contract";
import { Array, Config, Effect, FileSystem, Layer, Option, Path, Schema, String } from "effect";
import { TestConsole } from "effect/testing";
import { vi } from "vitest";
import { livePlanOperation, livePlanContinueOperation } from "../src/operations/plan.ts";
import { runOperation } from "../src/operations/run.ts";
import { cliLeg, sandbox, withPlatform } from "./equivalence.ts";

const prd =
  "# Capture {#prd.capture}\n\nKeep a note.\n\nDone when:\n\n- Draft: Reloading keeps the note. {#prd.capture#v1}\n";
const input = {
  part: [],
  provider: null,
  source: "cli",
  model: null,
  respec: false,
  stopAfter: null,
  dryRun: false,
};
const decision = (checkpoint: string) => (r: PlanResult) => {
  expect(r).toMatchObject({ kind: "needs-decision", checkpoint });
  if (r.kind !== "needs-decision") throw Error("Expected a planning decision");
  return r.decision;
};

const fixturePath = Effect.gen(function* () {
  const path = yield* Path.Path;
  const bin = yield* path.fromFileUrl(new URL("./fixtures/stub-claude", import.meta.url));
  const executablePath = yield* Config.String("PATH");
  yield* Effect.acquireRelease(
    Effect.sync(() => vi.stubEnv("PATH", bin + delimiter + executablePath)),
    () => Effect.sync(() => vi.unstubAllEnvs()),
  );
});

it.effect.each([false, true])(
  "plan CLI matches the operation through acceptance or stale review (stale=%s)",
  (stale) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fixturePath;
      const cli = yield* sandbox;
      const api = yield* sandbox;
      const at = (repo: typeof cli, name: string) => path.join(repo.root, ".cairn", name);
      yield* Effect.forEach([cli, api], (repo) =>
        cliLeg(["init"]).pipe(
          Effect.provide(repo.checkout),
          Effect.andThen(fs.writeFileString(at(repo, "prd.md"), prd)),
        ),
      );
      const args = (more: ReadonlyArray<string>) =>
        cliLeg(Array.appendAll(["plan", "--json"], more)).pipe(Effect.provide(cli.checkout));
      const call = Effect.fn("planTest.cli")(function* (more: ReadonlyArray<string>) {
        const before = yield* TestConsole.logLines;
        yield* args(more);
        const lines = yield* TestConsole.logLines;
        const printed = Array.drop(lines, Array.length(before));
        expect(printed).toHaveLength(1);
        return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PlanResult))(
          Option.getOrThrow(Array.head(printed)),
        );
      });
      const next = (id: string, answer: string | null, answers: Record<string, string> = {}) =>
        runOperation(livePlanContinueOperation, { decision: id, answer, answers }).pipe(
          Effect.provide(api.checkout),
        );
      const cliStart = yield* call(["--source", "cli"]).pipe(Effect.map(decision("statements")));
      const apiStart = yield* runOperation(livePlanOperation, input).pipe(
        Effect.provide(api.checkout),
        Effect.map(decision("statements")),
      );
      const answers = path.join(cli.root, "answers.json");
      yield* fs.writeFileString(answers, '{"prd.capture#v1":"accept"}');
      const cliSpec = yield* call(["--continue", cliStart, "--answers", answers]).pipe(
        Effect.map(decision("spec")),
      );
      const apiSpec = yield* next(apiStart, null, { "prd.capture#v1": "accept" }).pipe(
        Effect.map(decision("spec")),
      );
      if (stale) {
        yield* Effect.forEach([cli, api], (repo) =>
          fs
            .writeFileString(at(repo, "spec.md"), "# Edited\n")
            .pipe(Effect.andThen(fs.writeFileString(at(repo, "manifest.json"), "malformed"))),
        );
        const error = yield* Effect.flip(next(apiSpec, "yes"));
        yield* Effect.flip(args(["--continue", cliSpec, "--answer", "yes"]));
        const lines = yield* TestConsole.logLines;
        const actual = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(OperationError))(
          Option.getOrThrow(Array.last(lines)),
        );
        expect(actual).toEqual(error);
        expect(error).toMatchObject({
          code: "stale-decision",
          changed: [],
          message: expect.stringContaining(".cairn/spec.md"),
        });
        return;
      }
      const cliTasks = yield* call(["--continue", cliSpec, "--answer", "yes"]).pipe(
        Effect.map(decision("tasks")),
      );
      const apiTasks = yield* next(apiSpec, "yes").pipe(Effect.map(decision("tasks")));
      const done = yield* call(["--continue", cliTasks, "--answer", "yes"]);
      const expectedDone = yield* next(apiTasks, "yes");
      expect(done).toEqual(expectedDone);
      yield* Effect.forEach(
        ["prd.md", "spec.md", "spec.json", "manifest.json", "events.jsonl"],
        (file) =>
          Effect.gen(function* () {
            const [actual, expected] = yield* Effect.all([
              fs.readFileString(at(cli, file)),
              fs.readFileString(at(api, file)),
            ]);
            expect(actual).toBe(expected);
          }),
      );
    }).pipe(withPlatform),
  60_000,
);

it.effect.each([true, false])(
  "terminal planning (automatic=%s) reaches the reviewed manifest",
  (automatic) =>
    Effect.gen(function* () {
      yield* fixturePath;
      const repo = yield* sandbox;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const at = (name: string) => path.join(repo.root, ".cairn", name);
      yield* cliLeg(["init"]).pipe(Effect.provide(repo.checkout));
      yield* fs.writeFileString(at("prd.md"), prd);
      const prompts: string[] = [];
      yield* cliLeg(
        automatic ? ["plan", "--source", "cli", "--yes"] : ["plan", "--source", "cli"],
      ).pipe(
        Effect.provide(
          Layer.merge(
            repo.checkout,
            scriptedTerminal(["accept", "yes", "set t1 opus high", "yes"], (line) =>
              Effect.sync(() => {
                prompts.push(line);
              }),
            ),
          ),
        ),
        Effect.provideService(TerminalCapabilities.TerminalCapabilities, {
          canAnimate: false,
          canColor: false,
          canPrompt: true,
        }),
      );
      expect(prompts).toEqual(
        automatic
          ? []
          : [
              "Is this what you meant? [a]ccept, [r]ewrite, [d]elete, [s]kip: ",
              "Draft tasks from this spec? [y/N] ",
              "Write manifest.json? [y/N, set <task> <model> [reasoning]] ",
              "Write manifest.json? [y/N, set <task> <model> [reasoning]] ",
            ],
      );
      const runs = yield* fs.readDirectory(at("runs"));
      expect(Array.filter(runs, (name) => name !== ".gitignore")).toEqual([
        expect.stringMatching(/^\d/u),
      ]);
      const lines = yield* TestConsole.logLines;
      expect(Array.contains(lines, draftWarning(1))).toBe(automatic);
      const accepted = yield* fs.readFileString(at("prd.md"));
      expect(String.includes("Draft:")(accepted)).toBe(automatic);
      const saved = yield* fs.readFileString(at("manifest.json"));
      const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(Manifest))(saved);
      expect(manifest.tasks[0]).toMatchObject({
        title: "Keep a note",
        model: automatic ? "sonnet" : "opus",
      });
    }).pipe(withPlatform),
  60_000,
);

it.effect(
  "the first terminal answer survives interruption at the next statement",
  () =>
    Effect.gen(function* () {
      yield* fixturePath;
      const repo = yield* sandbox;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(repo.root, ".cairn", "prd.md");
      yield* cliLeg(["init"]).pipe(Effect.provide(repo.checkout));
      yield* fs.writeFileString(file, prd + "- Draft: A second behavior. {#prd.capture#v2}\n");
      let prompts = 0;
      const terminal = scriptedTerminal(["accept"], () =>
        ++prompts === 2 ? Effect.interrupt : Effect.void,
      );
      yield* cliLeg(["plan", "--source", "cli"]).pipe(
        Effect.provide(Layer.merge(repo.checkout, terminal)),
        Effect.provideService(TerminalCapabilities.TerminalCapabilities, {
          canAnimate: false,
          canColor: false,
          canPrompt: true,
        }),
        Effect.exit,
      );
      expect(prompts).toBe(2);
      const kept = yield* fs.readFileString(file);
      expect(kept).toContain("- Reloading keeps the note.");
      expect(kept).toContain("- Draft: A second behavior.");
    }).pipe(withPlatform),
  60_000,
);
