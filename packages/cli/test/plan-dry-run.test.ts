import { TaskDraft, defaultConfig } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Record,
  Ref,
  Result,
  Schema,
  Scope,
  String,
} from "effect";
import { TestConsole } from "effect/testing";

import { recorded } from "../src/commands/plan.ts";
import { Git } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { Planner, PlannerError } from "../src/planner.ts";
import { RunLog } from "../src/run-log.ts";
import { totalsLine } from "../src/print-stack.ts";
import { scriptedTerminal } from "./fixtures/scripted-terminal.ts";
import { stubPlanner } from "./fixtures/stub-planner.ts";
import { reportedError, terminalPlan } from "./fixtures/plan-terminal.ts";

const PRD = "# Notes\n\n## Capture\n\nKeep a note.\n";

const SPEC =
  "# Spec\n\n## Capture\n\n- Implements: `prd.capture`\n- Files: `src/capture.ts`\n\nKeep a note.\n";

const DRAFTS = [
  Schema.decodeSync(TaskDraft)({
    category: "feature",
    dependsOn: [],
    files: ["src/capture.ts"],
    model: "sonnet",
    prdSections: ["prd.capture"],
    reasoning: "high",
    specSections: ["spec.capture"],
    title: "Add capture",
  }),
];

const NAMES = ["prd.md", "spec.md", "spec.json", "manifest.json", "config.json"] as const;

/** A planner that answers every call with the scripted spec and drafts, and counts its calls. */
const scriptedPlanner = (calls: Ref.Ref<number>) =>
  Layer.succeed(
    Planner,
    stubPlanner({
      spec: () => Ref.update(calls, (count) => count + 1).pipe(Effect.as(SPEC)),
      tasks: () => Ref.update(calls, (count) => count + 1).pipe(Effect.as(DRAFTS)),
    }),
  );

const inRepository = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer));

/** A repository whose `.cairn/` holds `files`, and a way to run `prd plan --dry-run` in it. */
const setup = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* fs.makeDirectory(path.join(root, ".cairn"));
    yield* Effect.forEach(
      Record.toEntries(files),
      ([name, content]) => fs.writeFileString(path.join(root, ".cairn", name), content),
      { discard: true },
    );
    // What a dry run must leave alone: every path under the root, a staging directory included, and the
    // bytes of each file in .cairn/. The operation journal, .cairn/cairn.db, records every prd plan.
    const snapshot = Effect.all({
      contents: Effect.forEach(NAMES, (name) =>
        fs.readFileString(path.join(root, ".cairn", name)).pipe(
          Effect.asSome,
          Effect.catchTag("PlatformError", () => Effect.succeedNone),
        ),
      ),
      listing: Effect.map(fs.readDirectory(root, { recursive: true }), (names) =>
        Array.sort(
          Array.filter(names, (name) => !String.startsWith(".cairn/cairn.db")(name)),
          String.Order,
        ),
      ),
    });
    const run = (options: Partial<Parameters<typeof terminalPlan>[0]> = {}) =>
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        const asked = yield* Ref.make<ReadonlyArray<string>>([]);
        const before = yield* TestConsole.logLines;
        const result = yield* Effect.result(
          terminalPlan({ respec: false, spec: false, yes: false, ...options, dryRun: true }).pipe(
            Effect.provide(
              Layer.mergeAll(
                scriptedTerminal([], (line) => Ref.update(asked, Array.append(line))),
                scriptedPlanner(calls),
                MainCheckout.fixed(root),
                Git.memory(),
                ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
              ),
            ),
          ),
        );
        const after = yield* TestConsole.logLines;
        return {
          asked: yield* Ref.get(asked),
          calls: yield* Ref.get(calls),
          lines: Array.filter(Array.drop(after, Array.length(before)), Predicate.isString),
          result,
        };
      });
    return { run, snapshot };
  });

it.effect(
  "a dry run leaves .cairn/'s listing and every file's bytes as they were and asks nothing",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { run, snapshot } = yield* setup({ "prd.md": PRD });
        const before = yield* snapshot;
        const { asked, calls, lines, result } = yield* run();
        const after = yield* snapshot;
        expect(Result.isSuccess(result)).toBe(true);
        expect(after).toEqual(before);
        expect(asked).toEqual([]);
        expect(calls).toBe(2);
        expect(lines).toContain("  t1  pending  Add capture  sonnet/high  new");
        expect(lines).not.toContain("Wrote .cairn/manifest.json");
      }),
    ),
);

it.effect("the totals line counts what the scripted plan holds", () =>
  inRepository(
    Effect.gen(function* () {
      const { run } = yield* setup({ "prd.md": PRD });
      const { lines } = yield* run();
      expect(Array.last(lines)).toEqual(
        Option.some(
          expect.stringMatching(
            /^planned 2 sections, 1 tasks, 0 lint errors, 0 flags in [\d.]+s with cli claude default$/u,
          ),
        ),
      );
    }),
  ),
);

it.effect("--provider and --model replace the config's planner for the run", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, snapshot } = yield* setup({
        "config.json": '{"planner":{"source":"cli","cli":"codex","route":"direct"}}',
        "prd.md": PRD,
      });
      const before = yield* snapshot;
      const { lines } = yield* run({
        planner: { model: "small-one", provider: "openai", source: "api" },
      });
      expect(Option.getOrUndefined(Array.last(lines))).toMatch(/ with api openai small-one$/u);
      const after = yield* snapshot;
      expect(after).toEqual(before);
    }),
  ),
);

it.effect("--source api without a model fails before any call", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, snapshot } = yield* setup({ "prd.md": PRD });
      const before = yield* snapshot;
      const { calls, result } = yield* run({
        planner: { model: undefined, provider: undefined, source: "api" },
      });
      expect(Option.getOrUndefined(reportedError(result))).toMatchObject({
        code: "planner-refused",
        message: expect.stringContaining("planner.model is required when planner.source is api"),
      });
      const after = yield* snapshot;
      expect(calls).toBe(0);
      expect(after).toEqual(before);
    }),
  ),
);

it.prop(
  "the totals line names every count, the seconds and the planner",
  {
    errors: Schema.Int,
    flags: Schema.Int,
    model: Schema.NonEmptyString,
    sections: Schema.Int,
    seconds: Schema.Int,
    tasks: Schema.Int,
  },
  ({ errors, flags, model, sections, seconds, tasks }) => {
    expect(
      totalsLine({ agent: "codex", errors, flags, model, sections, seconds, source: "cli", tasks }),
    ).toBe(
      `planned ${sections} sections, ${tasks} tasks, ${errors} lint errors, ${flags} flags in ${seconds}s with cli codex ${model}`,
    );
  },
);

it.effect(
  "a dry run records a step entry for the spec and for the tasks, in the order they ran",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { run } = yield* setup({ "prd.md": PRD });
        yield* run();
        const entries = yield* RunLog.entries;
        const steps = Array.filterMap(entries, (entry) =>
          entry.kind === "step" ? Result.succeed(entry.step) : Result.failVoid,
        );
        expect(Array.filter(steps, (step) => step === "spec" || step === "tasks")).toEqual([
          "spec",
          "tasks",
        ]);
      }).pipe(Effect.provide(RunLog.memory)),
    ),
);

it.effect(
  "a run whose planner fails records a start entry and an end entry with failed and the message",
  () =>
    inRepository(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(root, ".cairn"));
        yield* fs.writeFileString(path.join(root, ".cairn", "prd.md"), PRD);
        const failing = Layer.succeed(
          Planner,
          stubPlanner({
            spec: () =>
              Effect.fail(new PlannerError({ call: "spec", reason: "the model is down" })),
          }),
        );
        const options = { dryRun: true, respec: false, spec: false, yes: false };
        const result = yield* Effect.result(
          recorded(options, defaultConfig, terminalPlan(options)).pipe(
            Effect.provide(
              Layer.mergeAll(
                scriptedTerminal([], () => Effect.void),
                failing,
                MainCheckout.fixed(root),
                Git.memory(),
                ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
              ),
            ),
          ),
        );
        expect(Result.isFailure(result)).toBe(true);
        const entries = yield* RunLog.entries;
        const kinds = Array.map(entries, (entry) => entry.kind);
        expect([Array.head(kinds), Array.last(kinds)]).toEqual([
          Option.some("start"),
          Option.some("end"),
        ]);
        // The spec step failed, so it still recorded its wall time, and the tasks step never began.
        const steps = Array.filterMap(entries, (entry) =>
          entry.kind === "step" ? Result.succeed(entry.step) : Result.failVoid,
        );
        expect(Array.contains(steps, "spec")).toBe(true);
        expect(Array.contains(steps, "tasks")).toBe(false);
        const end = Array.findLast(entries, (entry) => entry.kind === "end");
        expect(
          Option.map(end, (entry) => entry.kind === "end" && [entry.outcome, entry.error]),
        ).toEqual(Option.some(["failed", expect.stringContaining("the model is down")]));
      }).pipe(Effect.provide(RunLog.memory)),
    ),
);

it.effect(
  "a run prints its breakdown and its folder to stderr when it ends, and a failed run does too",
  () =>
    inRepository(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(root, ".cairn"));
        yield* fs.writeFileString(path.join(root, ".cairn", "prd.md"), PRD);
        const options = { dryRun: true, respec: false, spec: false, yes: false };
        const services = Layer.mergeAll(
          scriptedTerminal([], () => Effect.void),
          Layer.succeed(
            Planner,
            stubPlanner({
              spec: () =>
                Effect.fail(new PlannerError({ call: "spec", reason: "the model is down" })),
            }),
          ),
          MainCheckout.fixed(root),
          Git.memory(),
          ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
        );
        yield* Effect.result(
          recorded(options, defaultConfig, terminalPlan(options)).pipe(
            Effect.provide(Layer.merge(services, RunLog.folder(root))),
          ),
        );
        const lines = yield* TestConsole.errorLines;
        const text = Array.filter(lines, Predicate.isString);
        expect(
          Array.some(
            text,
            (line) => String.startsWith("step")(line) && String.includes("model")(line),
          ),
        ).toBe(true);
        expect(Array.some(text, (line) => String.startsWith("total")(line))).toBe(true);
        const folder = Array.findFirst(text, String.startsWith("Run folder: "));
        expect(Option.isSome(folder)).toBe(true);
        const where = Option.getOrElse(
          Option.map(folder, String.replace("Run folder: ", "")),
          () => "",
        );
        const written = yield* fs.readFileString(path.join(where, "run.jsonl"));
        expect(String.includes('"kind":"end"')(written)).toBe(true);
      }),
    ),
);
