import { createHash } from "node:crypto";

import { JudgmentsJson, Manifest, SpecIndexJson, TaskDraft, TaskId } from "@prddd/contract";
import { Judgment } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  Context,
  Deferred,
  Effect,
  Equal,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Predicate,
  Record,
  Ref,
  Result,
  Schema,
  Scope,
  String,
  Struct,
} from "effect";
import { TestClock, TestConsole } from "effect/testing";

import {
  DRAFT_QUESTION,
  EDIT_SPEC,
  INDEX_GRACE,
  INDEX_NOT_SAVED,
  JUDGING_SKIPPED,
  ManifestRefused,
  needsPlanner,
  RespecRefused,
  SPEC_CHANGED,
  UP_TO_DATE,
  appliedOnce,
  WRITE_QUESTION,
} from "../src/commands/plan.ts";
import { inputsOf } from "@prddd/core/judging/questions";

import { Git, GitHistory } from "../src/git.ts";
import { Judge, JudgeError, inputHashesOf } from "../src/judge.ts";
import { breakdownOf } from "../src/print-run.ts";
import { RunLog } from "../src/run-log.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { Planner, PlannerError } from "../src/planner.ts";
import { targetName } from "../src/print-judgments.ts";
import { scriptedTerminal } from "./fixtures/scripted-terminal.ts";
import { defaults, scriptedJudge } from "./scripted-judge.ts";
import type { Script } from "./scripted-judge.ts";
import { stubPlanner } from "./fixtures/stub-planner.ts";
import { terminalPlan } from "./fixtures/plan-terminal.ts";

const PRD = "# Notes\n\n## Capture\n\nKeep a note.\n";

const SPEC =
  "# Spec\n\n## Capture\n\n- Implements: `prd.capture`\n- Files: `src/capture.ts`\n\nKeep a note.\n";

const draft = (title: string, specSection: string) =>
  Schema.decodeSync(TaskDraft)({
    category: "feature",
    dependsOn: [],
    files: ["src/capture.ts"],
    model: "sonnet",
    prdSections: ["prd.capture"],
    reasoning: "high",
    specSections: [specSection],
    title,
  });

const DRAFTS = [draft("Add capture", "spec.capture")];

/** What the scripted planner was asked, and what the person was asked and answered. */
class Seen extends Context.Service<
  Seen,
  {
    readonly shown: Ref.Ref<ReadonlyArray<string>>;
    readonly specs: Ref.Ref<ReadonlyArray<string>>;
    readonly tasks: Ref.Ref<ReadonlyArray<{ readonly prd: string; readonly spec: string }>>;
  }
>()("@prddd/cli/test/Seen") {}

/** A planner that answers `spec` with `markdown` and `tasks` with `drafts`, and remembers each call. */
const scriptedPlanner = (
  markdown: string,
  drafts: ReadonlyArray<TaskDraft>,
  split: (draft: TaskDraft) => ReadonlyArray<TaskDraft>,
) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const seen = Seen.of({
        shown: yield* Ref.make<ReadonlyArray<string>>([]),
        specs: yield* Ref.make<ReadonlyArray<string>>([]),
        tasks: yield* Ref.make<ReadonlyArray<{ readonly prd: string; readonly spec: string }>>([]),
      });
      const planner = stubPlanner({
        spec: (prd) => Ref.update(seen.specs, Array.append(prd)).pipe(Effect.as(markdown)),
        tasks: (prd, spec) =>
          Ref.update(seen.tasks, Array.append({ prd, spec })).pipe(Effect.as(drafts)),
        splitTask: (whole) => Effect.succeed(split(whole)),
      });
      return Context.make(Seen, seen).pipe(Context.add(Planner, planner));
    }),
  );

interface Plan {
  readonly answers?: ReadonlyArray<string>;
  readonly drafts?: ReadonlyArray<TaskDraft>;
  /** The judge of the run: none provides no `Judge`, as `prd plan` does without a key. */
  readonly judge?: Layer.Layer<Judge> | typeof Layer.empty;
  readonly options?: {
    readonly dryRun?: boolean;
    readonly respec?: boolean;
    readonly spec?: boolean;
    readonly yes?: boolean;
  };
  readonly spec?: string;
  /** What `Planner.splitTask` answers. */
  readonly split?: (draft: TaskDraft) => ReadonlyArray<TaskDraft>;
}

const NAMES = ["prd.md", "spec.md", "manifest.json", "judgments.json"] as const;

/** A repository root whose `.cairn/` holds the given files, and a way to run `prd plan` in it. */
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
    /** A file of `.cairn/`: none when it is not there. */
    const read = (name: string) =>
      fs.readFileString(path.join(root, ".cairn", name)).pipe(
        Effect.asSome,
        Effect.catchTag("PlatformError", () => Effect.succeedNone),
      );
    const text = (name: string) => read(name).pipe(Effect.map(Option.getOrElse(() => "")));
    const write = (name: string, content: string) =>
      fs.writeFileString(path.join(root, ".cairn", name), content);
    const snapshot = Effect.forEach(NAMES, read);
    // One in-memory repository for every run, so a commit a test makes is what the next run reads.
    const built = yield* Layer.build(Git.memory());
    const repository = Layer.succeedContext(built);
    /** A commit on main with `task`'s Cairn-Task trailer: the base branch reaches it, so the task lands. */
    const land = (task: string) =>
      Effect.gen(function* () {
        const history = yield* GitHistory;
        return yield* history.commit("main", {
          files: ["src/capture.ts"],
          sections: [],
          session: null,
          subject: `Build ${task}`,
          taskId: TaskId.make(task),
        });
      }).pipe(Effect.provide(repository));
    /** An event line that starts `task`, so its derived status leaves pending. */
    const start = (task: string) =>
      write(
        "events.jsonl",
        `{"ts":"2026-11-30T00:00:00.000Z","taskId":"${task}","status":"running"}\n`,
      );
    const run = ({
      answers = [],
      drafts = DRAFTS,
      judge = Layer.empty,
      options: { dryRun = false, respec = false, spec: stopAfterSpec = false, yes = false } = {},
      spec = SPEC,
      split = () => [],
    }: Plan = {}) => {
      const services = Layer.mergeAll(
        scriptedTerminal(answers, (line) =>
          Seen.use((seen) => Ref.update(seen.shown, Array.append(line))),
        ).pipe(Layer.provideMerge(scriptedPlanner(spec, drafts, split))),
        MainCheckout.fixed(root),
        repository,
        ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
        judge,
      );
      return Effect.gen(function* () {
        const before = yield* TestConsole.logLines;
        const result = yield* Effect.result(
          terminalPlan({ dryRun, respec, spec: stopAfterSpec, yes }),
        );
        const seen = yield* Seen;
        const specs = yield* Ref.get(seen.specs);
        const tasks = yield* Ref.get(seen.tasks);
        const shown = yield* Ref.get(seen.shown);
        const after = yield* TestConsole.logLines;
        return {
          calls: { specs, tasks },
          lines: Array.filter(Array.drop(after, Array.length(before)), Predicate.isString),
          result,
          shown,
        };
      }).pipe(Effect.provide(services));
    };
    const needs = ({
      respec = false,
      spec = false,
    }: { readonly respec?: boolean; readonly spec?: boolean } = {}) =>
      needsPlanner({ respec, spec, yes: false }).pipe(
        Effect.provide(Layer.mergeAll(MainCheckout.fixed(root), repository)),
      );
    return { land, needs, read, root, run, snapshot, start, text, write };
  });

const inRepository = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer));

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest));

it.effect("answering no after the spec leaves spec.md written and no manifest", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, run, text } = yield* setup({ "prd.md": PRD });
      const { calls, lines, result, shown } = yield* run({ answers: ["n"] });
      const spec = yield* text("spec.md");
      const prd = yield* text("prd.md");
      const manifest = yield* read("manifest.json");
      const index = yield* text("spec.json");
      expect(index).toContain("spec.capture");
      expect(Result.isSuccess(result)).toBe(true);
      expect(shown).toEqual([`${DRAFT_QUESTION} `]);
      expect(calls.tasks).toEqual([]);
      expect(Array.length(calls.specs)).toBe(1);
      expect(manifest).toEqual(Option.none());
      expect(spec).toContain("{#spec.capture}");
      expect(prd).toContain("{#prd.capture}");
      expect(lines).toEqual([
        "Added prd.notes",
        "Added prd.capture",
        JUDGING_SKIPPED,
        "spec.spec  .cairn/spec.md:1",
        "spec.capture  .cairn/spec.md:3  implements prd.capture",
        EDIT_SPEC,
      ]);
    }),
  ),
);

const INDEXED = { artifacts: [], decisions: [], requirements: [], summary: "", tests: [] };

const freshPlan = (
  root: string,
  calls: Partial<Pick<Context.Service.Shape<typeof Planner>, "index" | "tasks">>,
  yes: boolean,
  terminal = scriptedTerminal([]),
  judge: Layer.Layer<Judge> | typeof Layer.empty = Layer.empty,
) =>
  terminalPlan({ respec: false, spec: false, yes }).pipe(
    Effect.provide(
      Layer.mergeAll(
        judge,
        MainCheckout.fixed(root),
        Git.memory(),
        Layer.succeed(
          Planner,
          stubPlanner(Struct.assign(calls, { spec: () => Effect.succeed(SPEC) })),
        ),
        terminal,
      ),
    ),
  );

it.effect("the index is saved before the spec review, and the manifest review sees it", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, root, text } = yield* setup({ "prd.md": PRD });
      const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
      const calls = {
        index: () => Effect.succeed(INDEXED),
        tasks: () =>
          Effect.gen(function* () {
            const shown = yield* Ref.get(prompts);
            expect(shown).toEqual([`${DRAFT_QUESTION} `]);
            return DRAFTS;
          }),
      };
      const terminal = scriptedTerminal(["y", "n"], (question) =>
        Effect.gen(function* () {
          yield* Ref.update(prompts, Array.append(question));
          const index = yield* text("spec.json");
          expect(index).toContain("spec.capture");
        }),
      );
      yield* freshPlan(root, calls, false, terminal);
      const shown = yield* Ref.get(prompts);
      expect(shown).toEqual([`${DRAFT_QUESTION} `, `${WRITE_QUESTION} `]);
      const manifest = yield* read("manifest.json");
      expect(manifest).toEqual(Option.none());
    }),
  ),
);
it.effect("interrupting the first prompt preserves the generated sections' provenance", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, root, text } = yield* setup({ "prd.md": PRD });
      const prompted = yield* Deferred.make<void>();
      const terminal = scriptedTerminal([], (question) =>
        Effect.gen(function* () {
          expect(question).toBe(`${DRAFT_QUESTION} `);
          yield* Deferred.succeed(prompted, undefined);
          return yield* Effect.never;
        }),
      );
      const run = yield* Effect.forkChild(
        freshPlan(root, { index: () => Effect.succeed(INDEXED) }, false, terminal),
      );
      yield* Deferred.await(prompted);
      yield* Fiber.interrupt(run);
      const contents = yield* text("spec.json");
      const index = yield* Schema.decodeEffect(SpecIndexJson)(contents);
      expect(Array.map(index.sections, ({ id }) => id)).toContain("spec.capture");
      expect(Array.every(index.sections, ({ writtenFrom }) => writtenFrom.body !== null)).toBe(
        true,
      );
      const manifest = yield* read("manifest.json");
      expect(manifest).toEqual(Option.none());
    }),
  ),
);
it.effect("interrupting a --yes run while it drafts tasks keeps the index it saved", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, root, text } = yield* setup({ "prd.md": PRD });
      const drafting = yield* Deferred.make<void>();
      const run = yield* Effect.forkChild(
        freshPlan(
          root,
          {
            index: () => Effect.succeed(INDEXED),
            tasks: () => Deferred.succeed(drafting, undefined).pipe(Effect.andThen(Effect.never)),
          },
          true,
        ),
      );
      yield* Deferred.await(drafting);
      yield* Fiber.interrupt(run);
      const contents = yield* text("spec.json");
      const index = yield* Schema.decodeEffect(SpecIndexJson)(contents);
      expect(Array.map(index.sections, ({ id }) => id)).toContain("spec.capture");
      expect(Array.every(index.sections, ({ writtenFrom }) => writtenFrom.body !== null)).toBe(
        true,
      );
      const manifest = yield* read("manifest.json");
      expect(manifest).toEqual(Option.none());
      const errors = yield* TestConsole.errorLines;
      expect(errors).not.toContain(INDEX_NOT_SAVED);
    }),
  ),
);
it.effect("an interrupted run that saved its index does not say the index was lost", () =>
  inRepository(
    Effect.gen(function* () {
      // The judgments on disk do not decode, so the checkpoint fails after it has saved the index.
      const { root, text } = yield* setup({ "judgments.json": "not json", "prd.md": PRD });
      const indexing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const run = yield* Effect.forkChild(
        freshPlan(
          root,
          {
            index: () =>
              Deferred.succeed(indexing, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as(INDEXED),
              ),
          },
          true,
          scriptedTerminal([]),
          scriptedJudge(),
        ),
      );
      yield* Deferred.await(indexing);
      // The interrupt waits for the index, which answers once the interrupt has begun.
      const interrupt = yield* Effect.forkChild(Fiber.interrupt(run));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(interrupt);
      const contents = yield* text("spec.json");
      const index = yield* Schema.decodeEffect(SpecIndexJson)(contents);
      expect(Array.every(index.sections, ({ writtenFrom }) => writtenFrom.body !== null)).toBe(
        true,
      );
      const judgments = yield* text("judgments.json");
      expect(judgments).toBe("not json");
      const errors = yield* TestConsole.errorLines;
      expect(errors).not.toContain(INDEX_NOT_SAVED);
    }),
  ),
);
it.effect.each([
  { name: "that asks", yes: false },
  { name: "with --yes", yes: true },
])("an interrupted run $name stops waiting for an index that never answers", ({ yes }) =>
  inRepository(
    Effect.gen(function* () {
      const { read, root } = yield* setup({ "prd.md": PRD });
      const indexing = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const drafted = yield* Ref.make(0);
      const run = yield* Effect.forkChild(
        freshPlan(
          root,
          {
            index: () =>
              Deferred.succeed(indexing, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(Deferred.succeed(stopped, undefined)),
              ),
            tasks: () => Ref.update(drafted, (n) => n + 1).pipe(Effect.as(DRAFTS)),
          },
          yes,
        ),
      );
      yield* Deferred.await(indexing);
      const interrupt = yield* Effect.forkChild(Fiber.interrupt(run));
      yield* TestClock.adjust(INDEX_GRACE);
      yield* Fiber.join(interrupt);
      const cancelled = yield* Deferred.isDone(stopped);
      expect(cancelled).toBe(true);
      const errors = yield* TestConsole.errorLines;
      expect(errors).toContain(INDEX_NOT_SAVED);
      const index = yield* read("spec.json");
      expect(index).toEqual(Option.none());
      const manifest = yield* read("manifest.json");
      expect(manifest).toEqual(Option.none());
      const drafts = yield* Ref.get(drafted);
      expect(drafts).toBe(0);
    }),
  ),
);
it.effect(
  "a failed task draft leaves the fresh spec and its index available for the next run",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { root, read, text } = yield* setup({ "prd.md": PRD });
        const failure = new PlannerError({ call: "tasks", reason: "unavailable" });
        const calls = {
          tasks: () => Effect.fail(failure),
          index: () => Effect.succeed(INDEXED),
        };
        const result = yield* Effect.flip(freshPlan(root, calls, true));
        expect(result).toMatchObject({ code: "plan-failed", message: "unavailable" });
        const spec = yield* text("spec.md");
        expect(spec).toContain("spec.capture");
        const index = yield* text("spec.json");
        expect(index).toContain("spec.capture");
        const manifest = yield* read("manifest.json");
        expect(manifest).toEqual(Option.none());
      }),
    ),
);
it.effect("a failed index stops the run before any task draft, without writing a manifest", () =>
  inRepository(
    Effect.gen(function* () {
      const { root, read } = yield* setup({ "prd.md": PRD });
      const failure = new PlannerError({ call: "index", reason: "unavailable" });
      const drafted = yield* Ref.make(0);
      const result = yield* Effect.flip(
        freshPlan(
          root,
          {
            tasks: () => Ref.update(drafted, (n) => n + 1).pipe(Effect.as(DRAFTS)),
            index: () => Effect.fail(failure),
          },
          true,
        ),
      );
      const drafts = yield* Ref.get(drafted);
      const manifest = yield* read("manifest.json");
      expect(result).toMatchObject({ code: "plan-failed", message: "unavailable" });
      expect(drafts).toBe(0);
      expect(manifest).toEqual(Option.none());
    }),
  ),
);
it.effect("an edit at the first review reaches both the task proposal and the index", () =>
  inRepository(
    Effect.gen(function* () {
      const { root, text, write } = yield* setup({ "prd.md": PRD });
      const edit = "## New requirement {#spec.review-edit}\n\nInclude the reviewer’s words.\n";
      const terminal = scriptedTerminal(["y", "n"], (question) =>
        question === `${DRAFT_QUESTION} `
          ? text("spec.md").pipe(
              Effect.map(String.replace("## Capture", "## Renamed capture")),
              Effect.flatMap((spec) => write("spec.md", `${spec}\n${edit}`)),
              Effect.orDie,
            )
          : Effect.void,
      );
      yield* freshPlan(
        root,
        {
          tasks: (_prd, spec, sections) =>
            Effect.sync(() => {
              expect(spec).toContain(String.trimEnd(edit));
              expect(sections).toContain("spec.review-edit");
              return DRAFTS;
            }),
          index: ({ body, title }) =>
            Effect.succeed({
              artifacts: [],
              decisions: [],
              requirements: [],
              summary: `Indexed ${title}: ${body}`,
              tests: [],
            }),
        },
        false,
        terminal,
      );
      const index = yield* text("spec.json");
      expect(index).toContain("Indexed Renamed capture:");
      expect(index).toContain("spec.review-edit");
      expect(index).toContain("Include the reviewer’s words.");
    }),
  ),
);

it.effect(
  "an edit during the task request is preserved and prevents publishing its stale proposal",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { root, read, text, write } = yield* setup({ "prd.md": PRD });
        const edit = "Edited while the model was drafting.";
        const result = yield* Effect.result(
          freshPlan(
            root,
            {
              tasks: (_prd, spec) =>
                write("spec.md", `${spec}\n${edit}\n`).pipe(Effect.orDie, Effect.as(DRAFTS)),
            },
            true,
          ),
        );
        const failure = Result.getFailure(result);
        expect(Option.getOrUndefined(failure)).toMatchObject({
          code: "stale-decision",
          message: expect.stringContaining(SPEC_CHANGED),
        });
        const spec = yield* text("spec.md");
        const manifest = yield* read("manifest.json");
        expect(spec).toContain(edit);
        expect(manifest).toEqual(Option.none());
      }),
    ),
);

it.effect("a second run does not call Planner.spec and plans from the edited file", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, text, write } = yield* setup({ "prd.md": PRD });
      yield* run({ answers: ["n"] });
      const written = yield* text("spec.md");
      const edited = `${written}Edited by a person.\n`;
      yield* write("spec.md", edited);
      const { calls, lines, result, shown } = yield* run({ answers: ["y"] });
      const manifestText = yield* text("manifest.json");
      const manifest = yield* decodeManifest(manifestText);
      expect(Result.isSuccess(result)).toBe(true);
      expect(calls.specs).toEqual([]);
      // Every section is one to draft for, so the tasks call is sent all of them.
      expect(Array.map(calls.tasks, ({ spec }) => spec)).toEqual([String.trimEnd(edited)]);
      expect(shown).toEqual([`${WRITE_QUESTION} `]);
      expect(Array.map(manifest.tasks, (task) => [task.id, task.title, task.branch])).toEqual([
        ["t1", "Add capture", "notes/01-add-capture"],
      ]);
      expect(lines).toEqual([
        JUDGING_SKIPPED,
        "no history in feature",
        "Stack 1",
        "  t1  pending  Add capture  sonnet/high  new",
        ".cairn/manifest.json task-without-statement t1 carries no done-when statement: none of prd.capture has one.",
        "Wrote .cairn/manifest.json",
        "Drew the stack diagram in .cairn/spec.md",
      ]);
      const after = yield* text("spec.md");
      expect(String.startsWith(edited)(after)).toBe(true);
      expect(after).toContain("cairn:stacks");
    }),
  ),
);

it.effect("the manifest records the SHA-256 of prd.md as it stands after the run", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, text } = yield* setup({ "prd.md": PRD });
      yield* run({ answers: ["y", "y"] });
      const prd = yield* text("prd.md");
      const manifestText = yield* text("manifest.json");
      const manifest = yield* decodeManifest(manifestText);
      expect(manifest.source).toEqual({
        prd: createHash("sha256").update(prd, "utf8").digest("hex"),
      });
    }),
  ),
);

it.effect("--spec writes the spec and stops without asking", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, run } = yield* setup({ "prd.md": PRD });
      const { calls, result, shown } = yield* run({ options: { spec: true } });
      const spec = yield* read("spec.md");
      const manifest = yield* read("manifest.json");
      expect(Result.isSuccess(result)).toBe(true);
      expect(shown).toEqual([]);
      expect(calls.tasks).toEqual([]);
      expect(Option.isSome(spec)).toBe(true);
      expect(manifest).toEqual(Option.none());
    }),
  ),
);

it.effect("--yes writes both without asking", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, run } = yield* setup({ "prd.md": PRD });
      const { result, shown } = yield* run({ options: { yes: true } });
      const spec = yield* read("spec.md");
      const manifest = yield* read("manifest.json");
      expect(Result.isSuccess(result)).toBe(true);
      expect(shown).toEqual([]);
      expect(Option.isSome(spec)).toBe(true);
      expect(Option.isSome(manifest)).toBe(true);
    }),
  ),
);

it.effect('a plan that is written prints "The plan is up to date." and changes nothing', () =>
  inRepository(
    Effect.gen(function* () {
      const { run, snapshot } = yield* setup({ "prd.md": PRD });
      yield* run({ options: { yes: true } });
      const before = yield* snapshot;
      const { calls, lines, result, shown } = yield* run({ answers: ["y"] });
      const after = yield* snapshot;
      expect(Result.isSuccess(result)).toBe(true);
      expect(lines).toEqual([UP_TO_DATE]);
      expect(calls).toEqual({ specs: [], tasks: [] });
      expect(shown).toEqual([]);
      expect(after).toEqual(before);
    }),
  ),
);

it.effect("a lint error refuses the write and leaves the manifest as it was", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, run } = yield* setup({ "prd.md": PRD });
      yield* run({ options: { yes: true } });
      const before = yield* read("manifest.json");
      const { lines, result, shown } = yield* run({
        drafts: [draft("Add capture", "spec.missing")],
        options: { respec: true, yes: true },
      });
      const after = yield* read("manifest.json");
      expect(Option.getOrUndefined(Result.getFailure(result))).toMatchObject({
        code: "manifest-refused",
        message: new ManifestRefused({ errors: 1 }).message,
      });
      expect(Option.isSome(before)).toBe(true);
      expect(after).toEqual(before);
      expect(shown).toEqual([]);
      expect(Array.some(lines, String.includes("unknown-section"))).toBe(true);
    }),
  ),
);

it.effect("--respec is refused when an event has started a task, and changes nothing", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, snapshot, start } = yield* setup({ "prd.md": PRD });
      yield* run({ options: { yes: true } });
      yield* start("t1");
      const before = yield* snapshot;
      const { calls, result } = yield* run({ options: { respec: true, yes: true } });
      const after = yield* snapshot;
      expect(Option.getOrUndefined(Result.getFailure(result))).toMatchObject({
        code: "respec-refused",
        message: new RespecRefused({ tasks: ["t1"] }).message,
      });
      expect(calls).toEqual({ specs: [], tasks: [] });
      expect(after).toEqual(before);
    }),
  ),
);

it.effect(
  "--respec is refused once a trailered commit on the base lands a task, and changes nothing",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { land, needs, run, snapshot } = yield* setup({ "prd.md": PRD });
        yield* run({ options: { yes: true } });
        const untouched = yield* Effect.result(needs({ respec: true }));
        yield* land("t1");
        const before = yield* snapshot;
        const { calls, result } = yield* run({ options: { respec: true, yes: true } });
        const after = yield* snapshot;
        expect(untouched).toEqual(Result.succeed(true));
        expect(Option.getOrUndefined(Result.getFailure(result))).toMatchObject({
          code: "respec-refused",
          message: new RespecRefused({ tasks: ["t1"] }).message,
        });
        expect(calls).toEqual({ specs: [], tasks: [] });
        expect(after).toEqual(before);
      }),
    ),
);

it.effect("--respec writes the spec and the manifest again when every task is pending", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, text } = yield* setup({ "prd.md": PRD });
      yield* run({ options: { yes: true } });
      const { calls, result } = yield* run({
        drafts: [draft("Add notes", "spec.capture")],
        options: { respec: true, yes: true },
      });
      const manifest = yield* text("manifest.json");
      expect(Result.isSuccess(result)).toBe(true);
      expect(Array.length(calls.specs)).toBe(1);
      expect(manifest).toContain("Add notes");
    }),
  ),
);

it.effect("prints judging as skipped once without a Judge, and says nothing with one", () =>
  inRepository(
    Effect.gen(function* () {
      const first = yield* setup({ "prd.md": PRD });
      const without = yield* first.run({ options: { yes: true } });
      const second = yield* setup({ "prd.md": PRD });
      const withJudge = yield* second.run({ judge: scriptedJudge(), options: { yes: true } });
      const judged = yield* second.text("judgments.json");
      expect(Array.filter(without.lines, (line) => line === JUDGING_SKIPPED)).toEqual([
        JUDGING_SKIPPED,
      ]);
      expect(Array.contains(withJudge.lines, JUDGING_SKIPPED)).toBe(false);
      expect(judged).toContain("jev-1.14.0");
    }),
  ),
);

it("the skip message names both ways to enable judging", () => {
  expect(JUDGING_SKIPPED).toContain("TYPESAFE_API_KEY");
  expect(JUDGING_SKIPPED).toContain("judge.gatewayTokenEnv");
});

it.effect.prop(
  "any answer but yes writes no manifest",
  [Schema.String.check(Schema.isPattern(/^[^yY\s]/u))],
  ([answer]) =>
    inRepository(
      Effect.gen(function* () {
        const { read, run } = yield* setup({ "prd.md": PRD });
        const { result } = yield* run({ answers: ["y", answer] });
        const spec = yield* read("spec.md");
        const manifest = yield* read("manifest.json");
        expect(Result.isSuccess(result)).toBe(true);
        expect(Option.isSome(spec)).toBe(true);
        expect(manifest).toEqual(Option.none());
      }),
    ),
  { arbitrary: { runs: 10 } },
);

it.effect("the model is needed only by a run that calls the planner", () =>
  inRepository(
    Effect.gen(function* () {
      const { land, needs, run } = yield* setup({ "prd.md": PRD });
      const fresh = yield* needs();
      yield* run({ options: { spec: true } });
      const specOnly = yield* needs({ spec: true });
      const tasksToDraft = yield* needs();
      yield* run({ options: { yes: true } });
      const upToDate = yield* needs();
      const respec = yield* needs({ respec: true });
      yield* land("t1");
      const refused = yield* Effect.result(needs({ respec: true }));
      expect([fresh, specOnly, tasksToDraft, upToDate, respec]).toEqual([
        true,
        false,
        true,
        false,
        true,
      ]);
      expect(refused).toEqual(Result.fail(new RespecRefused({ tasks: ["t1"] })));
    }),
  ),
);

it.effect("redrawing a diagram after a heading rename needs a planner to refresh its prose", () =>
  inRepository(
    Effect.gen(function* () {
      const { needs, run, text, write } = yield* setup({ "prd.md": PRD });
      yield* run({ options: { yes: true } });
      const generated = yield* text("spec.md");
      const renamed = String.replace("## Capture", "## Renamed capture")(generated);
      yield* write("spec.md", renamed);
      const unchangedDiagram = yield* needs();
      expect(unchangedDiagram).toBe(false);
      const drifted = String.replace("```mermaid", "```mermaid\n  %% outdated diagram")(renamed);
      expect(drifted).not.toBe(renamed);
      yield* write("spec.md", drifted);
      const redraw = yield* needs();
      expect(redraw).toBe(true);
    }),
  ),
);

const decodeJudgments = Schema.decodeUnknownEffect(JudgmentsJson);

/** `judgments.json` as decoded, from a way to read a file of `.cairn/` as text. */
const judgmentsIn = (text: (name: string) => Effect.Effect<string, unknown>) =>
  text("judgments.json").pipe(Effect.flatMap(decodeJudgments));

const manifestIn = (text: (name: string) => Effect.Effect<string, unknown>) =>
  text("manifest.json").pipe(Effect.flatMap(decodeManifest));

/** Each judgment as `target question`, in a fixed order. */
const askedOf = (judgments: ReadonlyArray<Judgment>) =>
  Array.sort(
    Array.map(judgments, ({ question, target }) => `${targetName(target)} ${question}`),
    Order.String,
  );

/** Two drafts that keep every spec section and file of `whole`, the second after the first. */
const halves = (whole: TaskDraft): ReadonlyArray<TaskDraft> => [
  Struct.evolve(whole, { title: (title) => `${title} a` }),
  Struct.evolve(whole, {
    dependsOn: () => [`${whole.title} a`],
    title: (title) => `${title} b`,
  }),
];

const tooLarge = (title: string): Script => ({
  answer: (asked, question) =>
    asked === title && question === "size"
      ? Option.some({ confidence: 0.9, label: "too_large" })
      : Option.none(),
});

it.effect("with the key set, every section, task and the stack is judged and recorded", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, text } = yield* setup({ "prd.md": PRD });
      const { lines, result } = yield* run({
        judge: scriptedJudge(),
        options: { yes: true },
      });
      const recorded = yield* judgmentsIn(text);
      expect(Result.isSuccess(result)).toBe(true);
      expect(Array.contains(lines, JUDGING_SKIPPED)).toBe(false);
      expect(recorded.model).toBe("jev-1.14.0");
      expect(askedOf(recorded.judgments)).toEqual(
        Array.sort(
          [
            "spec.spec size",
            "spec.spec faithful",
            "spec.spec inScope",
            "spec.spec buildable",
            "spec.capture size",
            "spec.capture faithful",
            "spec.capture inScope",
            "spec.capture buildable",
            "t1 size",
            "t1 matches",
            "t1 inScope",
            "t1 category",
            "t1 model",
            "t1 reasoning",
            "t1 ordered",
            "prd.capture built",
            "stack oneFeature",
          ],
          Order.String,
        ),
      );
      expect(Array.some(lines, String.includes("judge:"))).toBe(false);
    }),
  ),
);

it.effect(
  "every task judgment the plan records has the hash prd judge computes, so judging again asks nothing",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { run, text } = yield* setup({ "prd.md": PRD });
        // Two tasks that share a section and a file and do not depend on each other, so each is
        // the other's `others` once the stack is ordered.
        yield* run({
          drafts: [draft("Add capture", "spec.capture"), draft("Index captures", "spec.capture")],
          judge: scriptedJudge(),
          options: { yes: true },
        });
        const manifest = yield* manifestIn(text);
        const recorded = yield* judgmentsIn(text);
        const prd = yield* text("prd.md");
        const spec = yield* text("spec.md");
        const inputs = inputsOf(prd, spec, manifest);
        expect(Array.map(inputs.tasks, ({ input }) => Array.length(input.others))).toEqual([1, 1]);
        const hashes = yield* inputHashesOf(inputs, defaults);
        const tasks = Array.filter(recorded.judgments, ({ target }) => target.kind === "task");
        expect(Array.length(tasks)).toBeGreaterThan(0);
        expect(
          Array.filter(
            tasks,
            (judgment) =>
              !Array.some(
                hashes,
                ({ hash, target }) =>
                  Equal.equals(target, judgment.target) && hash === judgment.inputHash,
              ),
          ),
        ).toEqual([]);
      }),
    ),
);

it.effect(
  "a too_large draft is split before the stack is ordered, and the plan says so first",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { run, text } = yield* setup({ "prd.md": PRD });
        const { lines, result } = yield* run({
          judge: scriptedJudge(tooLarge("Add capture")),
          options: { yes: true },
          split: halves,
        });
        const manifest = yield* manifestIn(text);
        const recorded = yield* judgmentsIn(text);
        expect(Result.isSuccess(result)).toBe(true);
        expect(Array.map(manifest.tasks, (task) => [task.id, task.title])).toEqual([
          ["t1", "Add capture a"],
          ["t2", "Add capture b"],
        ]);
        const split = Array.filter(lines, String.startsWith("split"));
        expect(split).toEqual([
          'split  draft "Add capture": size is too_large, 0.9; split into 2 drafts: "Add capture a", "Add capture b"',
        ]);
        expect(Array.findFirstIndex(lines, String.startsWith("split"))).toEqual(
          Option.some(
            Option.getOrThrow(Array.findFirstIndex(lines, (line) => line === "Stack 1")) - 1,
          ),
        );
        // The split draft never got an ID; the drafts that replaced it did, and were judged again.
        expect(
          Array.map(
            Array.filter(recorded.judgments, (judgment) => judgment.question === "size"),
            ({ round, target }) => `${targetName(target)} ${round}`,
          ),
        ).toEqual(expect.arrayContaining(['draft "Add capture" 1', "t1 2", "t2 2"]));
        expect(Array.some(recorded.judgments, (judgment) => judgment.target.kind === "draft")).toBe(
          true,
        );
        expect(
          Array.some(
            recorded.judgments,
            (judgment) => judgment.target.kind === "task" && judgment.target.id === "t3",
          ),
        ).toBe(false);
      }),
    ),
);

it.effect("a confident model answer routes the task, and the plan names the task", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, text } = yield* setup({ "prd.md": PRD });
      const { lines } = yield* run({
        judge: scriptedJudge({
          answer: (_, question) =>
            question === "model" ? Option.some({ confidence: 0.9, label: "haiku" }) : Option.none(),
        }),
        options: { yes: true },
      });
      const manifest = yield* manifestIn(text);
      const recorded = yield* judgmentsIn(text);
      expect(Array.map(manifest.tasks, (task) => [task.id, task.model])).toEqual([["t1", "haiku"]]);
      expect(Array.filter(lines, String.startsWith("routed"))).toEqual([
        "routed  t1: model haiku, 0.9; routed sonnet to haiku",
      ]);
      expect(
        Array.map(
          Array.filter(recorded.judgments, (judgment) => judgment.action === "routed"),
          ({ question, target }) => [target, question],
        ),
      ).toEqual([[{ id: "t1", kind: "task" }, "model"]]);
    }),
  ),
);

it.effect(
  "a flag on the stack is printed after the stack, counted, and never blocks the write",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { read, run } = yield* setup({ "prd.md": PRD });
        const { lines, result } = yield* run({
          judge: scriptedJudge({
            probability: (title, question) =>
              title === "" && question === "oneFeature" ? Option.some(0.1) : Option.none(),
          }),
          options: { yes: true },
        });
        const manifest = yield* read("manifest.json");
        expect(Result.isSuccess(result)).toBe(true);
        expect(Option.isSome(manifest)).toBe(true);
        const flagged = Array.findFirstIndex(
          lines,
          String.startsWith("stack judge:oneFeature flag"),
        );
        const stack = Array.findFirstIndex(lines, (line) => line === "Stack 1");
        expect(Option.isSome(flagged)).toBe(true);
        expect(Option.getOrThrow(flagged)).toBeGreaterThan(Option.getOrThrow(stack));
        // The hint follows the flag, and the run finished without a label.
        expect(Array.take(Array.drop(lines, Option.getOrThrow(flagged) + 1), 2)).toEqual([
          "prd label stack oneFeature yes",
          "prd label stack oneFeature no",
        ]);
      }),
    ),
);

it.effect("the plan decides shared-file dependencies from source with and without a judge", () =>
  inRepository(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const names = ["collectNotes", "indexNotes", "exportNotes"];
      const spec =
        "# Spec\n\n" +
        Array.join(
          Array.map(
            names,
            (name) =>
              `## ${name} {#spec.${String.toLowerCase(name)}}\n\n- Implements: \`prd.capture\`\n- Files: \`src/capture.ts\`\n\nImplement \`${name}\`.\n`,
          ),
          "\n",
        );
      const drafts = Array.map(names, (name) =>
        draft(`Add ${name}`, `spec.${String.toLowerCase(name)}`),
      );
      yield* Effect.forEach(
        Array.cartesian([false, true], [false, true]),
        ([dependent, withJudge]) =>
          Effect.gen(function* () {
            const { root, run, text } = yield* setup({ "prd.md": PRD });
            yield* fs.makeDirectory(path.join(root, "src"));
            yield* fs.writeFileString(
              path.join(root, "src/capture.ts"),
              `export function collectNotes() { return ${dependent ? "indexNotes()" : "1"} }\nexport function indexNotes() { return 2 }\nexport function exportNotes() { return 3 }`,
            );
            const { lines, result } = yield* run({
              drafts,
              spec,
              judge: withJudge ? scriptedJudge() : Layer.empty,
              options: { yes: true },
            });
            expect(Result.isSuccess(result)).toBe(true);
            expect(lines).toContain("hotspots");
            const line = Array.findFirst(
              lines,
              String.includes(dependent ? "reorder the work" : "split the file"),
            );
            const reported = Option.getOrThrow(line);
            expect(reported).toContain("collectNotes");
            expect(reported).toContain("indexNotes");
            if (withJudge) {
              const recorded = yield* judgmentsIn(text);
              expect(
                Array.some(recorded.judgments, ({ question }) => question === "oneFeature"),
              ).toBe(true);
              expect(Array.some(recorded.judgments, ({ target }) => target.kind === "file")).toBe(
                false,
              );
            }
            if (!dependent) {
              expect(reported).toContain("t1 collectNotes");
              expect(reported).toContain("t2 indexNotes");
              expect(reported).toContain("t3 exportNotes");
            }
          }),
      );
    }),
  ),
);

it.effect("a dry run counts the flags in its totals and writes nothing", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, snapshot } = yield* setup({ "prd.md": PRD });
      const before = yield* snapshot;
      const { lines, result } = yield* run({
        judge: scriptedJudge({
          probability: (title, question) =>
            title === "" && question === "oneFeature" ? Option.some(0.1) : Option.none(),
        }),
        options: { dryRun: true },
      });
      const after = yield* snapshot;
      expect(Result.isSuccess(result)).toBe(true);
      expect(after).toEqual(before);
      expect(Array.some(lines, String.includes(" 1 flags in "))).toBe(true);
    }),
  ),
);

it.effect("a judge that fails leaves the planner's work as it was, says so, and plans on", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, run } = yield* setup({ "prd.md": PRD });
      const { lines, result } = yield* run({
        judge: Layer.succeed(
          Judge,
          Judge.of({
            ask: () => Effect.succeed([]),
            judge: () => Effect.fail(new JudgeError({ reason: "the model is down" })),
          }),
        ),
        options: { yes: true },
      });
      const manifest = yield* read("manifest.json");
      const judgments = yield* read("judgments.json");
      expect(Result.isSuccess(result)).toBe(true);
      expect(Option.isSome(manifest)).toBe(true);
      expect(judgments).toEqual(Option.none());
      expect(Array.filter(lines, String.startsWith("Judging failed"))).toEqual(
        Array.replicate("Judging failed: the model is down", 3),
      );
    }),
  ),
);

it.effect("the judgments of the spec step survive the tasks step in judgments.json", () =>
  inRepository(
    Effect.gen(function* () {
      const { run, text } = yield* setup({ "prd.md": PRD });
      yield* run({ judge: scriptedJudge(), options: { spec: true } });
      const first = yield* judgmentsIn(text);
      expect(Array.dedupe(Array.map(first.judgments, ({ target }) => target.kind))).toEqual([
        "section",
      ]);
      yield* run({ answers: ["y"], judge: scriptedJudge() });
      const second = yield* judgmentsIn(text);
      expect(
        Array.sort(
          Array.dedupe(Array.map(second.judgments, ({ target }) => target.kind)),
          Order.String,
        ),
      ).toEqual(["prd", "section", "stack", "task"]);
      // A section judged in the first run is kept once, not once per run.
      expect(askedOf(second.judgments)).toEqual(Array.dedupe(askedOf(second.judgments)));
    }),
  ),
);

it.effect(
  "a run that answers both questions records two wait entries, shown on the waiting row and in no step's model time",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { run } = yield* setup({ "prd.md": PRD });
        const { result } = yield* run({ answers: ["y", "y"] });
        expect(Result.isSuccess(result)).toBe(true);
        const entries = yield* RunLog.entries;
        const waits = Array.filterMap(entries, (entry) =>
          entry.kind === "wait" ? Result.succeed(entry.question) : Result.failVoid,
        );
        expect(waits).toEqual([DRAFT_QUESTION, WRITE_QUESTION]);
        const rows = breakdownOf(entries);
        const waiting = Array.findFirst(rows, (row) => row.name === "waiting");
        expect(Option.map(waiting, (row) => row.calls)).toEqual(Option.some(0));
        const waitedFor = Array.reduce(entries, 0, (sum, entry) =>
          entry.kind === "wait" ? sum + entry.seconds : sum,
        );
        expect(Option.map(waiting, (row) => row.wall)).toEqual(Option.some(waitedFor));
        // The planner is scripted, so no step made a model call to spend time in.
        expect(Array.every(rows, (row) => row.model === 0)).toBe(true);
      }).pipe(Effect.provide(RunLog.memory)),
    ),
);

it.effect("--yes asks nothing and records no wait", () =>
  inRepository(
    Effect.gen(function* () {
      const { run } = yield* setup({ "prd.md": PRD });
      yield* run({ options: { yes: true } });
      const entries = yield* RunLog.entries;
      expect(Array.some(entries, (entry) => entry.kind === "wait")).toBe(false);
    }).pipe(Effect.provide(RunLog.memory)),
  ),
);

it.effect("sets one model and reasoning at the task review", () =>
  inRepository(
    Effect.gen(function* () {
      const { root, text } = yield* setup({ "prd.md": PRD });
      const other = draft("Test capture", "spec.capture");
      const terminal = scriptedTerminal(["y", "set t1 opus high", "y"]);
      yield* freshPlan(
        root,
        { tasks: () => Effect.succeed(Array.append(DRAFTS, other)) },
        false,
        terminal,
      );
      const manifest = yield* text("manifest.json");
      const written = Schema.decodeSync(Schema.fromJsonString(Manifest))(manifest);
      expect(written.tasks[0]).toMatchObject({ id: "t1", model: "opus", reasoning: "high" });
      expect(written.tasks[1]?.model).toBe(other.model);
    }),
  ),
);

it.effect(
  "shows the routing evidence once and records the accepted override with the original answer",
  () =>
    inRepository(
      Effect.gen(function* () {
        const config = {
          routing: {
            catalog: {
              version: "new",
              models: Array.map(["sonnet", "opus"], (name) => ({
                name,
                id: name + "-new",
                provider: "p",
                description: name,
                routes: ["subscription"],
                harnesses: ["codex"],
                reasoning: ["high"],
                prices: [],
              })),
            },
            access: [{ provider: "p", route: "subscription", models: "all" }],
            harnesses: ["codex"],
          },
        };
        const stale = {
          version: 1,
          model: defaults.judge.model,
          catalogVersion: "old",
          policy: "subscriptions first, no ceiling",
          judgments: [
            {
              question: "model",
              answer: { label: "opus", probabilities: { opus: 1 } },
              at: "2026-11-29T12:00:00Z",
              inputHash: String.repeat(64)("a"),
              round: 1,
              target: { kind: "task", id: "t99" },
              verdict: "pass",
              action: "routed",
              message: "older choice",
              recommendation: {
                model: "opus",
                modelId: "opus-old",
                source: "judge",
                applied: true,
                reasoning: "high",
                evidence: [],
                uncertainties: [],
                alternative: null,
                policy: "subscriptions first, no ceiling",
              },
            },
          ],
        };
        const json = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
        const initialConfig = yield* json(config);
        const oldJudgments = yield* json(stale);
        const { run, text } = yield* setup({
          "judgments.json": oldJudgments,
          "prd.md": PRD,
          "config.json": initialConfig,
        });
        const { result, lines } = yield* run({
          judge: scriptedJudge({
            answer: (_, question) =>
              question === "model" ? Option.some({ label: "opus", confidence: 1 }) : Option.none(),
          }),
          answers: ["y", "set t1 sonnet high", "y"],
        });
        expect(Result.isSuccess(result)).toBe(true);
        const evidence = Array.filter(lines, String.startsWith("routing t1:"));
        expect(evidence).toHaveLength(1);
        expect(evidence[0]).toContain("candidate opus");
        const saved = yield* judgmentsIn(text);
        expect(
          Array.some(saved.judgments, (j) => j.target.kind === "task" && j.target.id === "t99"),
        ).toBe(false);
        const judgment = Option.getOrThrow(
          Array.findFirst(saved.judgments, (j) => j.question === "model"),
        );
        expect(judgment).toMatchObject({
          action: "none",
          answer: { label: "opus" },
          recommendation: { model: "opus", applied: false },
        });
        expect(judgment.message).toContain("Reviewer selected sonnet high");
      }),
    ),
);

/** A model choice recorded for task `id`, applied, from `source`. */
const judgment = (id: string, source: "judge" | "history", model: string) =>
  Schema.decodeUnknownSync(Judgment)({
    action: "routed",
    answer: { label: model, probabilities: {} },
    at: "2026-11-30T00:00:00.000Z",
    inputHash: String.repeat(64)("0"),
    message: `${source} applied ${model}`,
    question: source === "judge" ? "model" : "history",
    recommendation: {
      alternative: null,
      applied: true,
      evidence: [],
      model,
      modelId: model,
      policy: "test",
      reasoning: "high",
      source,
      uncertainties: [],
    },
    round: 1,
    target: { id, kind: "task" },
    verdict: "pass",
  });

it("history routing that applies its choice leaves the judge's choice for that task unapplied", () => {
  const settled = appliedOnce([
    judgment("t1", "judge", "opus"),
    judgment("t1", "history", "sonnet"),
    judgment("t2", "judge", "opus"),
  ]);
  const applied = Array.filter(settled, (j) => j.recommendation?.applied === true);
  expect(Array.map(applied, (j) => [targetName(j.target), j.recommendation?.model])).toEqual([
    ["t1", "sonnet"],
    ["t2", "opus"],
  ]);
  expect(Array.map(settled, ({ action }) => action)).toEqual(["none", "routed", "routed"]);
});

it.effect("declining the manifest at the terminal indexes nothing more", () =>
  inRepository(
    Effect.gen(function* () {
      const { read, root } = yield* setup({ "prd.md": PRD });
      const indexed = yield* Ref.make(0);
      const atReview = yield* Ref.make(-1);
      const terminal = scriptedTerminal(["y", "n"], (question) =>
        question === `${WRITE_QUESTION} `
          ? Effect.flatMap(Ref.get(indexed), (count) => Ref.set(atReview, count))
          : Effect.void,
      );
      yield* freshPlan(
        root,
        {
          index: () => Ref.update(indexed, (count) => count + 1).pipe(Effect.as(INDEXED)),
          tasks: () => Effect.succeed(DRAFTS),
        },
        false,
        terminal,
      );
      const reviewed = yield* Ref.get(atReview);
      const total = yield* Ref.get(indexed);
      expect(reviewed).toBeGreaterThan(0);
      expect(total).toBe(reviewed);
      const manifest = yield* read("manifest.json");
      expect(manifest).toEqual(Option.none());
    }),
  ),
);
