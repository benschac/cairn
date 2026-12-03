import { createHash } from "node:crypto";

import {
  Config as PrdddConfig,
  Judgments,
  Manifest,
  Slug,
  SpecSectionId,
  TaskDraft,
} from "@prddd/contract";
import type { Judgment } from "@prddd/contract";
import { SIDE_QUESTIONS, sideQuestionsFrom } from "@prddd/core/judging/side-questions";
import type { SideQuestions } from "@prddd/core/judging/side-questions";
import type { JudgingInputs } from "@prddd/core/judging/questions";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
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
  Result,
  Schema,
  Scope,
  String,
  Struct,
} from "effect";
import { SqlClient } from "effect/sql";

import { Git } from "../src/git.ts";
import { Judge } from "../src/judge.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { judgeOperation } from "../src/operations/judge.ts";
import { runOperation } from "../src/operations/run.ts";
import { Planner } from "../src/planner.ts";
import { RunLog } from "../src/run-log.ts";
import { migrations, sqliteClient } from "../src/trace-store.ts";
import { scriptedTerminal } from "./fixtures/scripted-terminal.ts";
import { terminalPlan } from "./fixtures/plan-terminal.ts";
import { stubPlanner } from "./fixtures/stub-planner.ts";
import { defaults, scriptedJudge } from "./scripted-judge.ts";
import type { Script } from "./scripted-judge.ts";

const configOf = Schema.decodeSync(PrdddConfig);
const withSides = configOf({ judge: { sideQuestions: true } });
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJudgments = Schema.decodeUnknownSync(Schema.fromJsonString(Judgments));
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));
const decodeSides = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ id: Schema.String, wording: Schema.String, wordingHash: Schema.String }),
    ),
  ),
);

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The side question IDs of both main questions, in the order they are declared. */
const DECLARED = Array.appendAll(
  Array.map(SIDE_QUESTIONS.faithful, (side) => ["faithful", side] as const),
  Array.map(SIDE_QUESTIONS.inScope, (side) => ["inScope", side] as const),
);

const PRD = "# Product {#prd.product}\n\n## Store {#prd.store}\n";
const SPEC = `# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: \`prd.store\`\n\nKeep every note in one file on disk.\n`;
const MANIFEST = encodeJson({
  baseBranch: "main",
  feature: "product",
  tasks: [
    {
      branch: "cairn-mvp/01-store",
      commits: [],
      dependsOn: [],
      files: ["src/store.ts"],
      humanGate: { reasons: [], required: false },
      id: "t1",
      model: "sonnet",
      parent: null,
      prdSections: ["prd.store"],
      reasoning: "high",
      sessions: [],
      specSections: ["spec.store"],
      status: "pending",
      title: "Add the store",
      worktree: null,
    },
  ],
  version: 1,
});
const FILES: Record<string, string> = {
  ".cairn/manifest.json": MANIFEST,
  ".cairn/prd.md": PRD,
  ".cairn/spec.md": SPEC,
};

/** Judging inputs of two sections and no task, whose titles are their IDs. */
const sections = (...ids: ReadonlyArray<string>): JudgingInputs => ({
  prdSections: [],
  sections: Array.map(ids, (id) => ({
    id: SpecSectionId.make(id),
    input: { body: `Body of ${id}`, files: [], implements: [], title: id },
  })),
  stack: {
    feature: Slug.make("cairn-mvp"),
    goal: "Judge the plan",
    prdSections: [],
    tasks: [],
  },
  tasks: [],
});

const none: Judgments = { judgments: [], model: defaults.judge.model, version: 1 };

/** Judges `inputs` with a judge of `config` over `script`, keeping what the run log recorded. */
const judged = (
  inputs: JudgingInputs,
  previous: Judgments,
  script: Script,
  config: PrdddConfig,
  sides?: SideQuestions,
) =>
  Effect.gen(function* () {
    const result = yield* Judge.use((judge) => judge.judge(inputs, previous));
    const entries = yield* RunLog.entries;
    return { entries, result };
  }).pipe(Effect.provide(Layer.merge(scriptedJudge(script, config, sides), RunLog.memory)));

/** Judgments as they are without their side answers, and without the fields of `omitted`. */
const withoutSide = (judgments: ReadonlyArray<Judgment>, omitted?: "at") =>
  Array.map(judgments, (judgment) =>
    omitted === undefined ? Struct.omit(judgment, ["side"]) : Struct.omit(judgment, ["at", "side"]),
  );

/** The declared side questions with `named` reworded. */
const rewordedNamed = (wording: string) =>
  Effect.fromResult(
    sideQuestionsFrom({
      faithful: Array.prepend(Array.drop(SIDE_QUESTIONS.faithful, 1), { id: "named", wording }),
      inScope: SIDE_QUESTIONS.inScope,
    }),
  ).pipe(Effect.orDie);

/** The wording hash of side question `id` in a row's `side` column. */
const hashOf = (row: { readonly side: string }, id: string) =>
  Option.map(
    Array.findFirst(decodeSides(row.side), (side) => side.id === id),
    ({ wordingHash }) => wordingHash,
  );

const ofQuestion = (judgments: ReadonlyArray<Judgment>, question: string) =>
  Array.filter(judgments, (judgment) => judgment.question === question);

const callCount = (entries: ReadonlyArray<{ readonly kind: string }>) =>
  Array.length(Array.filter(entries, ({ kind }) => kind === "call"));

it.effect.prop(
  "with side questions on, faithful and inScope each list one side answer per declared side question, none with a verdict",
  [Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))],
  ([probability]) =>
    Effect.gen(function* () {
      const { result } = yield* judged(
        sections("spec.a"),
        none,
        {
          probability: (_, question) =>
            String.startsWith("side.")(question) ? Option.some(probability) : Option.none(),
        },
        withSides,
      );
      Array.forEach(["faithful", "inScope"] as const, (question) => {
        const [judgment] = ofQuestion(result.judgments, question);
        const declared = Array.filter(DECLARED, ([parent]) => parent === question);
        expect(judgment?.side).toEqual(
          Array.map(declared, ([, { id, wording }]) => ({
            answer: { probability },
            id,
            wording,
            wordingHash: sha256(wording),
          })),
        );
        // A side answer is these four fields and no verdict.
        Array.forEach(judgment?.side ?? [], (side) =>
          expect(Array.sort(Record.keys(side), Order.String)).toEqual([
            "answer",
            "id",
            "wording",
            "wordingHash",
          ]),
        );
      });
      const others = Array.filter(
        result.judgments,
        ({ question }) => question !== "faithful" && question !== "inScope",
      );
      expect(Array.every(others, ({ side }) => Array.isReadonlyArrayEmpty(side))).toBe(true);
    }),
  { arbitrary: { runs: 10 } },
);

it.effect(
  "with side questions off, no judgment has a side answer and no side question is asked",
  () =>
    Effect.gen(function* () {
      const { result } = yield* judged(sections("spec.a", "spec.b"), none, {}, defaults);
      expect(Array.every(result.judgments, ({ side }) => Array.isReadonlyArrayEmpty(side))).toBe(
        true,
      );
      expect(Array.every(result.asked, ({ side }) => Array.isReadonlyArrayEmpty(side))).toBe(true);
    }),
);

it.effect(
  "the run log holds the cost a call reports, and none for a call that reports none, never a guess",
  () =>
    Effect.gen(function* () {
      const { entries } = yield* judged(
        sections("spec.cheap", "spec.free"),
        none,
        { cost: (title) => (title === "spec.cheap" ? Option.some(0.002) : Option.none()) },
        withSides,
      );
      const costs = Array.filterMap(entries, (entry) =>
        entry.kind === "call" && entry.call === "judge"
          ? Result.succeed([entry.target, entry.costUsd] as const)
          : Result.failVoid,
      );
      expect(Array.sortWith(costs, ([target]) => target ?? "", Order.String)).toEqual([
        ["section spec.cheap", 0.002],
        ["section spec.free", undefined],
        ["the stack", undefined],
      ]);
    }),
);

it.effect("turning side questions on adds no call and changes no verdict, action or message", () =>
  Effect.gen(function* () {
    const inputs = sections("spec.a", "spec.b");
    const script: Script = {
      probability: (_, question) =>
        question === "faithful" || String.startsWith("side.faithful.named")(question)
          ? Option.some(0.1)
          : Option.none(),
    };
    const off = yield* judged(inputs, none, script, defaults);
    const on = yield* judged(inputs, none, script, withSides);
    expect(callCount(on.entries)).toBe(callCount(off.entries));
    expect(withoutSide(on.result.judgments)).toEqual(withoutSide(off.result.judgments));
  }),
);

it.effect(
  "a previous judgment is kept only when its side wording hashes equal the current set",
  () =>
    Effect.gen(function* () {
      const inputs = sections("spec.a", "spec.b");
      const first = yield* judged(inputs, none, {}, withSides);
      const again = yield* judged(inputs, first.result, {}, withSides);
      expect(callCount(again.entries)).toBe(0);
      expect(again.result.judgments).toEqual(first.result.judgments);

      // One side question of spec.a is reworded: only spec.a is asked again, with the new hash.
      const reworded = yield* rewordedNamed("Every behaviour is named in a sentence.");
      const after = yield* judged(inputs, first.result, {}, withSides, reworded);
      expect(callCount(after.entries)).toBe(2);
      const named = Array.flatMap(ofQuestion(after.result.judgments, "faithful"), ({ side }) =>
        Array.filter(side, ({ id }) => id === "named"),
      );
      expect(Array.map(named, ({ wordingHash }) => wordingHash)).toEqual(
        Array.replicate(sha256("Every behaviour is named in a sentence."), 2),
      );
      // The rewording does not touch what inScope's side answers hold.
      expect(ofQuestion(after.result.judgments, "inScope")).toEqual(
        Array.map(ofQuestion(first.result.judgments, "inScope"), (judgment) => ({
          ...judgment,
          at: expect.anything(),
        })),
      );
    }),
);

it.effect("two side questions that swap wordings are asked again", () =>
  Effect.gen(function* () {
    const inputs = sections("spec.a");
    const first = yield* judged(inputs, none, {}, withSides);
    const [named, statements] = Array.take(SIDE_QUESTIONS.faithful, 2);
    const swapped = yield* Effect.fromResult(
      sideQuestionsFrom({
        faithful: Array.appendAll(
          [
            { id: named?.id, wording: statements?.wording },
            { id: statements?.id, wording: named?.wording },
          ],
          Array.drop(SIDE_QUESTIONS.faithful, 2),
        ),
        inScope: SIDE_QUESTIONS.inScope,
      }),
    ).pipe(Effect.orDie);
    const after = yield* judged(inputs, first.result, {}, withSides, swapped);
    expect(callCount(after.entries)).toBe(1);
  }),
);

it.effect(
  "side questions turned off after a run with them on: nothing is asked and no side answer stays",
  () =>
    Effect.gen(function* () {
      const inputs = sections("spec.a");
      const first = yield* judged(inputs, none, {}, withSides);
      expect(
        Array.some(first.result.judgments, ({ side }) => Array.isReadonlyArrayNonEmpty(side)),
      ).toBe(true);
      const off = yield* judged(inputs, first.result, {}, defaults);
      expect(callCount(off.entries)).toBe(0);
      expect(
        Array.every(off.result.judgments, ({ side }) => Array.isReadonlyArrayEmpty(side)),
      ).toBe(true);
      expect(Array.map(off.result.judgments, Struct.omit(["side"]))).toEqual(
        Array.map(first.result.judgments, Struct.omit(["side"])),
      );
    }),
);

/** A temporary main checkout of `files` that `prd judge` runs in, with its example database. */
const repository = (files: Record<string, string> = FILES) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* Effect.forEach(
      Record.toEntries(files),
      ([name, content]) =>
        fs
          .makeDirectory(path.dirname(path.join(root, name)), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(path.join(root, name), content))),
      { discard: true },
    );
    const judge = (
      strict: boolean,
      script: Script = {},
      config: PrdddConfig = withSides,
      sides?: SideQuestions,
    ) =>
      runOperation(judgeOperation, { fresh: false, strict }).pipe(
        Effect.provide(
          Layer.mergeAll(scriptedJudge(script, config, sides), MainCheckout.fixed(root)),
        ),
      );
    const written = fs
      .readFileString(path.join(root, ".cairn", "judgments.json"))
      .pipe(Effect.map(decodeJudgments), Effect.orDie);
    const rows = SqlClient.SqlClient.use(
      (sql) =>
        sql<{
          readonly call: string;
          readonly question: string;
          readonly side: string;
          readonly sideKey: string;
          readonly target: string;
        }>`select * from judge_examples order by at, id`,
    ).pipe(
      Effect.provide(
        migrations.pipe(Layer.provideMerge(sqliteClient(path.join(root, ".cairn", "cairn.db")))),
      ),
      Effect.orDie,
    );
    return { judge, root, rows, written };
  });

const inRepository = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer));

const sideAt = (probability: number) => ({
  probability: (_: string, question: string) =>
    String.startsWith("side.")(question) ? Option.some(probability) : Option.none(),
});

it.effect(
  "prd judge --strict exits zero when every main answer passes and only a side answer is no",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, written } = yield* repository();
        const exit = yield* Effect.exit(judge(true, sideAt(0.05)));
        expect(Exit.isSuccess(exit)).toBe(true);
        const stored = yield* written;
        const sides = Array.flatMap(stored.judgments, ({ side }) => side);
        const sectionTargets = Array.dedupe(
          Array.map(
            Array.filter(stored.judgments, ({ target }) => target.kind === "section"),
            ({ target }) => encodeJson(target),
          ),
        );
        expect(Array.length(sides)).toBe(Array.length(sectionTargets) * Array.length(DECLARED));
        expect(Array.map(sides, ({ answer }) => answer)).toEqual(
          Array.replicate({ probability: 0.05 }, Array.length(sides)),
        );
        expect(Array.every(stored.judgments, ({ verdict }) => verdict !== "flag")).toBe(true);
      }),
    ),
);

it.effect("prd judge --strict still exits non-zero when a main answer is no", () =>
  inRepository(
    Effect.gen(function* () {
      const { judge } = yield* repository();
      const exit = yield* Effect.exit(
        judge(true, {
          probability: (_, question) =>
            question === "faithful" ? Option.some(0.05) : Option.none(),
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  ),
);

const PLAN_PRD = "# Notes\n\n## Capture\n\nKeep a note.\n";
const PLAN_SPEC =
  "# Spec\n\n## Capture\n\n- Implements: `prd.capture`\n- Files: `src/capture.ts`\n\nKeep a note.\n";
const DRAFT = {
  category: "feature",
  dependsOn: [],
  files: ["src/capture.ts"],
  model: "sonnet",
  prdSections: ["prd.capture"],
  reasoning: "high",
  specSections: ["spec.capture"],
  title: "Add capture",
};

/** `prd plan --yes` in a new checkout under `config`: the manifest it wrote and the judgments. */
const planned = (config: PrdddConfig) =>
  inRepository(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      yield* fs.writeFileString(path.join(root, ".cairn", "prd.md"), PLAN_PRD);
      yield* terminalPlan({ respec: false, spec: false, yes: true }).pipe(
        Effect.provide(
          Layer.mergeAll(
            scriptedJudge({}, config),
            MainCheckout.fixed(root),
            Git.memory(),
            ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
            Layer.succeed(
              Planner,
              stubPlanner({
                spec: () => Effect.succeed(PLAN_SPEC),
                tasks: () => Effect.succeed([Schema.decodeUnknownSync(TaskDraft)(DRAFT)]),
              }),
            ),
            scriptedTerminal([]),
          ),
        ),
      );
      const manifest = yield* fs.readFileString(path.join(root, ".cairn", "manifest.json"));
      const judgments = yield* fs.readFileString(path.join(root, ".cairn", "judgments.json"));
      return { judgments: decodeJudgments(judgments), manifest: decodeManifest(manifest) };
    }),
  );

it.effect(
  "prd plan --yes writes the same manifest and verdicts with side questions on and off",
  () =>
    Effect.gen(function* () {
      const off = yield* planned(defaults);
      const on = yield* planned(withSides);
      expect(on.manifest).toEqual(off.manifest);
      expect(withoutSide(on.judgments.judgments, "at")).toEqual(
        withoutSide(off.judgments.judgments, "at"),
      );
      expect(
        Array.some(on.judgments.judgments, ({ side }) => Array.isReadonlyArrayNonEmpty(side)),
      ).toBe(true);
      expect(
        Array.every(off.judgments.judgments, ({ side }) => Array.isReadonlyArrayEmpty(side)),
      ).toBe(true);
    }),
);

it.effect(
  "a reworded side question is asked again and the old answers stay under the old hash",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, rows } = yield* repository();
        yield* judge(false);
        const before = yield* rows;
        yield* judge(false);
        const unchanged = yield* rows;
        expect(unchanged).toEqual(before);

        const NEW = "Every behaviour is named in a sentence.";
        const reworded = yield* rewordedNamed(NEW);
        yield* judge(false, {}, withSides, reworded);
        const after = yield* rows;

        const faithful = (all: typeof before) =>
          Array.filter(
            all,
            ({ question, target }) =>
              question === "faithful" && String.includes("spec.store")(target),
          );
        const old = yield* Effect.fromOption(Array.head(faithful(before)));
        const fresh = yield* Effect.fromOption(
          Array.findFirst(faithful(after), ({ call }) => call !== old.call),
        );
        expect(Array.length(faithful(after))).toBe(2);
        // The earlier example is as it was, with the old wording's answers under the old hash.
        expect(Array.contains(after, old)).toBe(true);
        const original = yield* Effect.fromOption(Array.head(SIDE_QUESTIONS.faithful));
        expect(hashOf(old, "named")).toEqual(Option.some(sha256(original.wording)));
        expect(hashOf(fresh, "named")).toEqual(Option.some(sha256(NEW)));
        expect(old.sideKey).not.toBe(fresh.sideKey);
        expect(old.sideKey).toBe(
          Array.join(
            Array.sort(
              Array.map(SIDE_QUESTIONS.faithful, ({ wording }) => sha256(wording)),
              Order.String,
            ),
            ",",
          ),
        );
      }),
    ),
);
