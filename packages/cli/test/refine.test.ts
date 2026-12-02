import {
  Attempt,
  Sha256Hex,
  TaskId,
  Config as PrdddConfig,
  ManifestTask,
  PrdSectionId,
  SpecSectionId,
  TaskDraft,
} from "@prddd/contract";
import type { Judgment } from "@prddd/contract";
import { sectionIdsOf } from "@prddd/core/section-ids";
import { sectionsOf } from "@prddd/core/sections";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  DateTime,
  Context,
  Effect,
  Layer,
  Match,
  Number,
  Option,
  Order,
  Predicate,
  Record,
  Ref,
  Result,
  Schema,
  String,
  Struct,
  pipe,
} from "effect";
import { DecisionModel } from "effect/ai";
import type { Decision } from "effect/ai";

import { Judge } from "../src/judge.ts";
import { Planner, SplitDrafts, loadPrompts } from "../src/planner.ts";
import { historyRoute, refine, refineWith } from "../src/refine.ts";
import type { RefineInput } from "../src/refine.ts";
import {
  Script as ModelScript,
  scripted as scriptedModel,
  turnsOf,
} from "./fixtures/scripted-language-model.ts";
import { stubPlanner } from "./fixtures/stub-planner.ts";

/**
 * Nothing here reads a key or touches the network. The judge is `Judge.layerWith` over
 * `DecisionModel.make` with a scripted `decide`, and the planner splits by script. Both record
 * what they were asked.
 */
class Calls extends Context.Service<
  Calls,
  {
    /** The titles of the inputs the decision model was asked about, the stack's as "". */
    readonly decided: Effect.Effect<ReadonlyArray<string>>;
    /** The sections `splitSection` was given. */
    readonly sectionSplits: Effect.Effect<ReadonlyArray<string>>;
    /** The titles of the drafts `splitTask` was given. */
    readonly taskSplits: Effect.Effect<ReadonlyArray<string>>;
  }
>()("@prddd/cli/test/refine/Calls") {}

/** A rated or classified answer: the label and the confidence the model gives it. */
interface Pick {
  readonly confidence: number;
  readonly label: string;
}

interface Script {
  /** The answer to a rated or classified question about the target titled `title`. */
  readonly answer?: (title: string, question: string) => Option.Option<Pick>;
  /** The probability of a yes-or-no question about the target titled `title`; none keeps 0.9. */
  readonly probability?: (title: string, question: string) => Option.Option<number>;
  readonly splitSection?: (section: string) => string;
  readonly splitTask?: (draft: TaskDraft) => ReadonlyArray<TaskDraft>;
}

/** Sized right, and too unsure about a model or a reasoning level to change one. */
const defaultPick = (question: string, labels: ReadonlyArray<string>): Pick =>
  question === "size"
    ? { confidence: 0.9, label: "right" }
    : { confidence: 0.1, label: Option.getOrElse(Array.head(labels), () => "") };

/** The chosen label has `probability`; the others share the rest, so the distribution sums to 1. */
const oneHot = (labels: ReadonlyArray<string>, chosen: string, probability: number) => {
  const others = Number.max(Number.decrement(Array.length(labels)), 1);
  return Record.fromEntries(
    Array.map(
      labels,
      (label) =>
        [
          label,
          label === chosen
            ? Array.length(labels) > 1
              ? probability
              : 1
            : Number.divideUnsafe(Number.subtract(1, probability), others),
        ] as const,
    ),
  );
};

const answerFor = (
  title: string,
  name: string,
  decision: Exclude<Decision.Any, Decision.Locate>,
  script: Script,
): DecisionModel.ProviderAnswer => {
  const pick = (labels: ReadonlyArray<string>) =>
    Option.getOrElse(
      Option.flatMap(Option.fromUndefinedOr(script.answer), (answer) => answer(title, name)),
      () => defaultPick(name, labels),
    );
  return Match.value(decision).pipe(
    Match.tag("Probability", (): DecisionModel.ProviderAnswer => ({
      _tag: "Probability",
      probability: Option.getOrElse(
        Option.flatMap(Option.fromUndefinedOr(script.probability), (say) => say(title, name)),
        () => 0.9,
      ),
    })),
    Match.tag("Rate", ({ criteria }): DecisionModel.ProviderAnswer => {
      const labels = Array.map(criteria, Struct.get("label"));
      const { confidence, label } = pick(labels);
      return {
        _tag: "Rate",
        confidence,
        probabilities: oneHot(labels, label, confidence),
        rating: Option.getOrElse(
          Array.findFirstIndex(labels, (each) => each === label),
          () => 0,
        ),
      };
    }),
    Match.tag("Classify", ({ criteria }): DecisionModel.ProviderAnswer => {
      const labels = Record.keys(criteria);
      const { confidence, label } = pick(labels);
      return {
        _tag: "Classify",
        confidence,
        label,
        probabilities: oneHot(labels, label, confidence),
      };
    }),
    Match.exhaustive,
  );
};

const titleOf = (state: unknown) =>
  Predicate.hasProperty(state, "title") && Predicate.isString(state.title) ? state.title : "";

const scripted = (script: Script) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const decided = yield* Ref.make<ReadonlyArray<string>>([]);
      const sectionSplits = yield* Ref.make<ReadonlyArray<string>>([]);
      const taskSplits = yield* Ref.make<ReadonlyArray<string>>([]);
      const model = yield* DecisionModel.make({
        decide: (options) =>
          Effect.gen(function* () {
            const title = titleOf(options.state);
            yield* Ref.update(decided, Array.append(title));
            return {
              answers: Record.map(options.decisions, (decision, name) =>
                answerFor(title, name, decision, script),
              ),
              usage: { inputTokens: 1, outputTokens: 1 },
            };
          }),
      });
      const planner = stubPlanner({
        splitSection: (section) =>
          Effect.as(
            Ref.update(sectionSplits, Array.append(section)),
            Option.getOrElse(
              Option.map(Option.fromUndefinedOr(script.splitSection), (split) => split(section)),
              () => section,
            ),
          ),
        splitTask: (draft) =>
          Effect.as(
            Ref.update(taskSplits, Array.append(draft.title)),
            Option.getOrElse(
              Option.map(Option.fromUndefinedOr(script.splitTask), (split) => split(draft)),
              () => [draft],
            ),
          ),
      });
      return Layer.mergeAll(
        Layer.succeed(DecisionModel.DecisionModel, model),
        Layer.succeed(Planner, planner),
        Layer.succeed(
          Calls,
          Calls.of({
            decided: Ref.get(decided),
            sectionSplits: Ref.get(sectionSplits),
            taskSplits: Ref.get(taskSplits),
          }),
        ),
      );
    }),
  );

const configOf = Schema.decodeSync(PrdddConfig);
const defaults = configOf({});

const testing = (script: Script, config: PrdddConfig = defaults) =>
  Judge.layerWith(config).pipe(Layer.provideMerge(scripted(script)));

const taskSplitsOf = Calls.use((calls) => calls.taskSplits);
const sectionSplitsOf = Calls.use((calls) => calls.sectionSplits);
const decidedOf = Calls.use((calls) => calls.decided);

const PRD = `# prddd

## Judging the plan {#prd.judging-the-plan}

Judge the plan.

## CLI {#prd.cli}

The commands.
`;

const SPEC = `# prddd spec

## Judging {#spec.judging}

- Implements: \`prd.judging-the-plan\`

### Checkpoints {#spec.judging.checkpoints}

- Implements: \`prd.cli\`
- Files: \`packages/cli/src/refine.ts\`

Refine the spec and drafts.

### Verdicts {#spec.judging.verdicts}

- Files: \`packages/core/src/judging/verdicts.ts\`

Turn answers into verdicts.
`;

const specId = (id: string) => SpecSectionId.make(id);

const draft = (title: string): TaskDraft => ({
  category: "feature",
  dependsOn: [],
  files: ["packages/cli/src/refine.ts", "packages/cli/test/refine.test.ts"],
  model: "sonnet",
  prdSections: [PrdSectionId.make("prd.judging-the-plan")],
  reasoning: "high",
  specSections: [specId("spec.judging.checkpoints"), specId("spec.judging.verdicts")],
  title,
});

/** Nothing written in this run and no drafts: each test evolves what it needs. */
const base: RefineInput = {
  drafts: [],
  existing: [],
  prd: PRD,
  spec: SPEC,
  specGenerated: false,
  written: [],
};

/** A size answer that splits whatever it is asked about, when `title` matches. */
const tooLarge =
  (matches: (title: string) => boolean = () => true) =>
  (title: string, question: string): Option.Option<Pick> =>
    question === "size" && matches(title)
      ? Option.some({ confidence: 0.9, label: "too_large" })
      : Option.none();

/** Two drafts that keep everything `whole` has, the second depending on the first. */
const halves = (whole: TaskDraft): ReadonlyArray<TaskDraft> => [
  Struct.evolve(whole, { title: (title) => `${title} a` }),
  Struct.evolve(whole, {
    dependsOn: () => [`${whole.title} a`],
    title: (title) => `${title} b`,
  }),
];

/** Two sections that keep the keys and text of `section`: its heading text with ` a` and ` b`, no IDs. */
const sectionHalves = (section: string): string => {
  const lines = String.split(section, "\n");
  const unnamed = pipe(Array.headNonEmpty(lines), String.replace(/[ \t]*\{#[^}]+\}$/u, ""));
  const body = Array.join(Array.tailNonEmpty(lines), "\n");
  return `${unnamed} a\n${body}\n\n${unnamed} b\n${body}`;
};

const sizeOf = (judgments: ReadonlyArray<Judgment>, kind: "draft" | "section", name: string) =>
  Array.findFirst(
    judgments,
    (judgment) =>
      judgment.question === "size" &&
      (judgment.target.kind === "draft"
        ? kind === "draft" && judgment.target.title === name
        : judgment.target.kind === "section" && kind === "section" && judgment.target.id === name),
  );

it.effect(
  "one too_large answer causes one split, whose drafts are judged again and take its place",
  () =>
    Effect.gen(function* () {
      const result = yield* refineWith(
        Struct.evolve(base, {
          drafts: () => [
            draft("Refine"),
            Struct.evolve(draft("Plan"), { dependsOn: () => ["Refine"] }),
          ],
        }),
        defaults,
      );
      const splits = yield* taskSplitsOf;
      expect(splits).toEqual(["Refine"]);
      expect(Array.map(result.drafts, (each) => [each.title, each.dependsOn])).toEqual([
        ["Refine a", []],
        ["Refine b", ["Refine a"]],
        ["Plan", ["Refine a", "Refine b"]],
      ]);
      const split = sizeOf(result.judgments, "draft", "Refine");
      expect(Option.map(split, Struct.pick(["action", "round", "verdict"]))).toEqual(
        Option.some({ action: "split", round: 1, verdict: "flag" }),
      );
      expect(Option.map(split, Struct.get("message"))).toEqual(
        Option.some('size is too_large, 0.9; split into 2 drafts: "Refine a", "Refine b"'),
      );
      expect(
        Array.map(["Refine a", "Refine b", "Plan"], (title) =>
          Option.map(sizeOf(result.judgments, "draft", title), Struct.pick(["round", "verdict"])),
        ),
      ).toEqual([
        Option.some({ round: 2, verdict: "pass" }),
        Option.some({ round: 2, verdict: "pass" }),
        Option.some({ round: 1, verdict: "pass" }),
      ]);
    }).pipe(
      Effect.provide(
        testing({ answer: tooLarge((title) => title === "Refine"), splitTask: halves }),
      ),
    ),
);

it.effect("a split that drops a spec section or a file is discarded and the draft kept", () =>
  Effect.gen(function* () {
    const original = draft("Refine");
    const result = yield* refineWith(Struct.evolve(base, { drafts: () => [original] }), defaults);
    expect(result.drafts).toEqual([original]);
    const size = sizeOf(result.judgments, "draft", "Refine");
    expect(Option.map(size, Struct.pick(["action", "verdict"]))).toEqual(
      Option.some({ action: "none", verdict: "flag" }),
    );
    expect(Option.map(size, Struct.get("message"))).toEqual(
      Option.some(
        "size is too_large, 0.9; the split was discarded: it drops spec section spec.judging.verdicts, file packages/cli/test/refine.test.ts",
      ),
    );
    expect(Array.every(result.judgments, (judgment) => judgment.round === 1)).toBe(true);
  }).pipe(
    Effect.provide(
      testing({
        answer: tooLarge(),
        splitTask: (whole) => [
          Struct.evolve(whole, {
            files: () => ["packages/cli/src/refine.ts"],
            specSections: (): TaskDraft["specSections"] => [specId("spec.judging.checkpoints")],
            title: () => "Refine a",
          }),
          Struct.evolve(whole, {
            files: () => ["packages/cli/src/refine.ts"],
            specSections: (): TaskDraft["specSections"] => [specId("spec.judging.checkpoints")],
            title: () => "Refine b",
          }),
        ],
      }),
    ),
  ),
);

it.effect(
  "a split that drops a dependency of its draft or adds a file is discarded and the draft kept",
  () =>
    Effect.gen(function* () {
      const original = Struct.evolve(draft("Refine"), { dependsOn: () => ["t7", "Plan"] });
      const result = yield* refineWith(
        Struct.evolve(base, { drafts: () => [original, draft("Plan")] }),
        defaults,
      );
      expect(result.drafts).toEqual([original, draft("Plan")]);
      const size = sizeOf(result.judgments, "draft", "Refine");
      expect(Option.map(size, Struct.pick(["action", "verdict"]))).toEqual(
        Option.some({ action: "none", verdict: "flag" }),
      );
      expect(Option.map(size, Struct.get("message"))).toEqual(
        Option.some(
          "size is too_large, 0.9; the split was discarded: it drops dependency t7 and adds file packages/cli/src/extra.ts",
        ),
      );
    }).pipe(
      Effect.provide(
        testing({
          answer: tooLarge((title) => title === "Refine"),
          // "Refine a" keeps `Plan` and loses `t7`, and "Refine b" names a file "Refine" lacks.
          splitTask: (whole) => [
            Struct.evolve(whole, { dependsOn: () => ["Plan"], title: () => "Refine a" }),
            Struct.evolve(whole, {
              dependsOn: () => ["Refine a"],
              files: (files) => Array.append(files, "packages/cli/src/extra.ts"),
              title: () => "Refine b",
            }),
          ],
        }),
      ),
    ),
);

it.effect("rounds stop at judge.maxRounds even when every answer is too_large", () =>
  // Every maxRounds from 1 to 3, each with its own judge and planner.
  Effect.forEach([1, 2, 3], (maxRounds) => {
    const config = configOf({ judge: { maxRounds } });
    return Effect.gen(function* () {
      const result = yield* refineWith(
        Struct.evolve(base, {
          drafts: () => [draft("Refine")],
          written: () => [specId("spec.judging.verdicts")],
        }),
        config,
      );
      const splits = yield* taskSplitsOf;
      const sectionSplits = yield* sectionSplitsOf;
      // Each round but the last doubles what it judged.
      const splitCount = 2 ** (maxRounds - 1) - 1;
      const last = 2 ** (maxRounds - 1);
      expect([Array.length(splits), Array.length(sectionSplits)]).toEqual([splitCount, splitCount]);
      expect(Array.length(result.drafts)).toBe(last);
      expect(
        Array.max(
          Array.map(Array.append(result.judgments, { round: 1 }), Struct.get("round")),
          Order.Number,
        ),
      ).toBe(maxRounds);
      const lastSizes = Array.filter(
        result.judgments,
        (judgment) => judgment.question === "size" && judgment.round === maxRounds,
      );
      expect(Array.length(lastSizes)).toBe(2 * last);
      expect(
        Array.every(
          lastSizes,
          (judgment) =>
            judgment.verdict === "flag" &&
            judgment.action === "none" &&
            String.endsWith(`not split: round ${maxRounds} is judge.maxRounds`)(judgment.message),
        ),
      ).toBe(true);
    }).pipe(
      Effect.provide(
        testing({ answer: tooLarge(), splitSection: sectionHalves, splitTask: halves }, config),
      ),
    );
  }),
);

/**
 * The real `Planner` over a scripted model that answers every split with `replies`, in place of
 * the stub: what the model was sent is read back from the model's script.
 */
const plannerOver = (replies: ReadonlyArray<string>) =>
  Planner.layerWith(defaults).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(scriptedModel(Array.map(replies, (reply) => Effect.succeed(reply)))),
  );

const encodeSplit = Schema.encodeSync(Schema.fromJsonString(SplitDrafts));

const CHECKPOINTS = "Refine the spec and drafts.";
const VERDICTS = "Turn answers into verdicts.";

it.effect(
  "two drafts split in one round share an opening without the spec, and each is sent only its own request and its own spec sections",
  () =>
    Effect.gen(function* () {
      yield* refineWith(
        Struct.evolve(base, {
          drafts: (): ReadonlyArray<TaskDraft> => [
            Struct.assign(draft("Refine"), {
              specSections: [specId("spec.judging.checkpoints")] as const,
            }),
            // "Plan" names its section twice, and is still sent it once.
            Struct.assign(draft("Plan"), {
              specSections: [
                specId("spec.judging.verdicts"),
                specId("spec.judging.verdicts"),
              ] as const,
            }),
          ],
        }),
        defaults,
      );
      const requests = yield* ModelScript.use((script) => script.requests);
      const conversations = Array.map(requests, turnsOf);
      expect(Array.length(conversations)).toBe(2);
      const rules = yield* loadPrompts(defaults.judge.models, defaults.categories).pipe(
        Effect.flatMap((prompts) => prompts.splitOpening),
        Effect.provide(NodeServices.layer),
      );
      const asked = Array.map(conversations, (turns) => {
        expect(Array.map(turns, Struct.get("role"))).toEqual(["system", "user"]);
        const [opening = { text: "" }, own = { text: "" }] = turns;
        // Every split opens with the rules, the categories and the models, and nothing of the spec.
        expect(opening.text).toBe(rules);
        expect(opening.text).not.toContain(CHECKPOINTS);
        expect(opening.text).not.toContain(VERDICTS);
        return own.text;
      });
      expect(Array.map(asked, (text) => Array.length(String.split(text, VERDICTS)) - 1)).toEqual(
        expect.arrayContaining([0, 1]),
      );
      // One request names "Refine" and holds the section it builds, the other names "Plan" and
      // holds its own, and neither holds the other's draft or section.
      expect(
        Array.map(asked, (text) => [
          String.includes('"title": "Refine"')(text),
          String.includes(CHECKPOINTS)(text),
          String.includes('"title": "Plan"')(text),
          String.includes(VERDICTS)(text),
        ]),
      ).toEqual(
        expect.arrayContaining([
          [true, true, false, false],
          [false, false, true, true],
        ]),
      );
    }).pipe(
      // The real planner is merged last, so it takes the place of the stub `testing` provides.
      Effect.provide(
        Layer.merge(
          testing({ answer: tooLarge((title) => title === "Refine" || title === "Plan") }),
          plannerOver(Array.replicate(encodeSplit({ drafts: halves(draft("Split")) }), 2)),
        ),
      ),
    ),
);

/** A task the manifest already has, which a draft depends on by its ID. */
const stored = Schema.decodeSync(ManifestTask)({
  branch: "plan/07-store-the-trace",
  commits: [],
  dependsOn: [],
  files: ["packages/cli/src/store.ts"],
  humanGate: { reasons: [], required: false },
  id: "t7",
  model: "sonnet",
  parent: null,
  prdSections: ["prd.cli"],
  reasoning: "high",
  sessions: [],
  specSections: ["spec.judging.checkpoints"],
  status: "pending",
  title: "Store the trace",
  worktree: null,
});

it.effect(
  "a split's request lists each task its draft depends on with its files, and a planned task with its title",
  () =>
    Effect.gen(function* () {
      yield* refineWith(
        Struct.assign(base, {
          // A planned task by its ID, another draft by its title, and an ID the manifest lacks.
          drafts: [
            Struct.evolve(draft("Refine"), { dependsOn: () => ["t7", "Plan", "t99"] }),
            draft("Plan"),
          ],
          existing: [stored],
        }),
        defaults,
      );
      const requests = yield* ModelScript.use((script) => script.requests);
      expect(Array.length(requests)).toBe(1);
      const [[, own = { text: "" }] = []] = Array.map(requests, turnsOf);
      expect(own.text).toContain(
        "- `t7`: Store the trace (files: `packages/cli/src/store.ts`)\n- `Plan` (files: `packages/cli/src/refine.ts`, `packages/cli/test/refine.test.ts`)\n- `t99` (files: none)",
      );
    }).pipe(
      // The real planner is merged last, so it takes the place of the stub `testing` provides.
      Effect.provide(
        Layer.merge(
          testing({ answer: tooLarge((title) => title === "Refine") }),
          plannerOver([encodeSplit({ drafts: halves(draft("Split")) })]),
        ),
      ),
    ),
);

/** A confidence in `[0, 1]`, as the decision model gives one. */
const Confidence = Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 }));

it.effect.prop(
  "a model answer replaces the planner's model only at or above judge.minProbability",
  [Confidence],
  ([confidence]) =>
    Effect.gen(function* () {
      const result = yield* refineWith(
        Struct.evolve(base, {
          drafts: () => [Struct.evolve(draft("Refine"), { model: () => "opus" })],
        }),
        defaults,
      );
      const confident = Number.isGreaterThanOrEqualTo(confidence, defaults.judge.minProbability);
      const model = Array.findFirst(result.judgments, (judgment) => judgment.question === "model");
      expect(Array.map(result.drafts, Struct.get("model"))).toEqual([confident ? "haiku" : "opus"]);
      expect(Option.map(model, Struct.pick(["action", "verdict"]))).toEqual(
        Option.some(
          confident ? { action: "routed", verdict: "pass" } : { action: "none", verdict: "unsure" },
        ),
      );
      expect(
        Option.exists(model, (judgment) =>
          String.includes("routed opus to haiku")(judgment.message),
        ),
      ).toBe(confident);
    }).pipe(
      Effect.provide(
        testing({
          answer: (_, question) =>
            question === "model" ? Option.some({ confidence, label: "haiku" }) : Option.none(),
        }),
      ),
    ),
  { arbitrary: { runs: 30 } },
);

it.effect(
  "a confident reasoning answer routes the draft and an unsure one keeps the planner's",
  () =>
    Effect.gen(function* () {
      const result = yield* refineWith(
        Struct.evolve(base, { drafts: () => [draft("Refine"), draft("Plan")] }),
        defaults,
      );
      expect(Array.map(result.drafts, (each) => [each.title, each.model, each.reasoning])).toEqual([
        ["Refine", "sonnet", "low"],
        ["Plan", "sonnet", "high"],
      ]);
      expect(
        Array.filterMap(result.judgments, (judgment) =>
          judgment.action === "routed" ? Result.succeed(judgment.message) : Result.failVoid,
        ),
      ).toEqual(["reasoning low, 0.9; routed high to low"]);
    }).pipe(
      Effect.provide(
        testing({
          answer: (title, question) =>
            question === "reasoning" && title === "Refine"
              ? Option.some({ confidence: 0.9, label: "low" })
              : Option.none(),
        }),
      ),
    ),
);

it.effect(
  "a confidently too_large section is split into sections with IDs, which are judged again",
  () =>
    Effect.gen(function* () {
      const result = yield* refineWith(
        Struct.evolve(base, { specGenerated: () => true }),
        defaults,
      );
      expect(sectionIdsOf(result.spec)).toEqual([
        "spec.judging",
        "spec.judging.checkpoints-a",
        "spec.judging.checkpoints-b",
        "spec.judging.verdicts",
      ]);
      const split = sizeOf(result.judgments, "section", "spec.judging.checkpoints");
      expect(Option.map(split, Struct.pick(["action", "message", "round"]))).toEqual(
        Option.some({
          action: "split",
          message:
            "size is too_large, 0.9; split into spec.judging.checkpoints-a, spec.judging.checkpoints-b",
          round: 1,
        }),
      );
      expect(
        Array.map(
          [
            "spec.judging",
            "spec.judging.verdicts",
            "spec.judging.checkpoints-a",
            "spec.judging.checkpoints-b",
          ],
          (id) => Option.map(sizeOf(result.judgments, "section", id), Struct.get("round")),
        ),
      ).toEqual([Option.some(1), Option.some(1), Option.some(2), Option.some(2)]);
      // The replacements keep the keys they inherit and the ones they list.
      const replacements = Array.filter(sectionsOf(result.spec), (section) =>
        String.startsWith("Checkpoints ")(section.title),
      );
      expect(Array.map(replacements, (section) => section.keys.implements)).toEqual([
        ["prd.judging-the-plan", "prd.cli"],
        ["prd.judging-the-plan", "prd.cli"],
      ]);
    }).pipe(
      Effect.provide(
        testing({
          answer: tooLarge((title) => title === "Checkpoints"),
          splitSection: sectionHalves,
        }),
      ),
    ),
);

it.effect("a section split that drops an Implements is discarded and the spec kept", () =>
  Effect.gen(function* () {
    const result = yield* refineWith(Struct.evolve(base, { specGenerated: () => true }), defaults);
    expect(result.spec).toBe(SPEC);
    const size = sizeOf(result.judgments, "section", "spec.judging.checkpoints");
    expect(Option.map(size, Struct.pick(["action", "message", "verdict"]))).toEqual(
      Option.some({
        action: "none",
        message:
          "size is too_large, 0.9; the split was discarded: spec.judging.tasks drops Implements prd.cli",
        verdict: "flag",
      }),
    );
  }).pipe(
    Effect.provide(
      testing({
        answer: tooLarge((title) => title === "Checkpoints"),
        splitSection: () =>
          "### Sections {#spec.judging.sections}\n\n- Implements: `prd.cli`\n\nThe sections.\n\n### Tasks {#spec.judging.tasks}\n\n- Files: `packages/cli/src/refine.ts`\n\nThe tasks.",
      }),
    ),
  ),
);

it.effect(
  "a flagged inScope is reported with the section's and the draft's other answers and changes nothing",
  () =>
    Effect.gen(function* () {
      const given = Struct.evolve(base, {
        drafts: () => [draft("Refine")],
        specGenerated: () => true,
      });
      const result = yield* refineWith(given, defaults);
      const scope = Array.filter(result.judgments, (judgment) => judgment.question === "inScope");
      const kinds = Array.dedupe(Array.map(scope, (judgment) => judgment.target.kind));
      expect(Array.sort(kinds, Order.String)).toEqual(["draft", "section"]);
      expect(Array.every(scope, (judgment) => judgment.verdict === "flag")).toBe(true);
      expect(Array.every(scope, (judgment) => judgment.action === "none")).toBe(true);
      // Each target that was asked inScope was asked its other probability too.
      const questionsOf = (kind: "draft" | "section") =>
        Array.sort(
          Array.dedupe(
            Array.filterMap(result.judgments, (judgment) =>
              judgment.target.kind === kind &&
              (judgment.question === "faithful" ||
                judgment.question === "matches" ||
                judgment.question === "inScope")
                ? Result.succeed(judgment.question)
                : Result.failVoid,
            ),
          ),
          Order.String,
        );
      expect(questionsOf("section")).toEqual(["faithful", "inScope"]);
      expect(questionsOf("draft")).toEqual(["inScope", "matches"]);
      expect([result.spec, result.drafts]).toEqual([given.spec, given.drafts]);
      const splits = [yield* sectionSplitsOf, yield* taskSplitsOf];
      expect(splits).toEqual([[], []]);
    }).pipe(
      Effect.provide(
        testing({
          probability: (_, question) => (question === "inScope" ? Option.some(0) : Option.none()),
        }),
      ),
    ),
);

it.effect.prop(
  "a confident category is reported against the draft's and never changes it",
  [Schema.Literals(Array.map(defaults.categories, Struct.get("name")))],
  ([label]) =>
    Effect.gen(function* () {
      const given = Struct.evolve(base, { drafts: () => [draft("Refine")] });
      const result = yield* refineWith(given, defaults);
      const reported = Array.filter(result.judgments, (j) => j.question === "category");
      expect(Array.map(reported, (j) => [j.target.kind, j.action])).toEqual([["draft", "none"]]);
      expect(Array.map(reported, (j) => j.verdict)).toEqual([
        label === "feature" ? "pass" : "flag",
      ]);
      if (label !== "feature") {
        expect(Array.map(reported, (j) => j.message)).toEqual([
          expect.stringContaining(`category ${label} differs from the manifest's feature`),
        ]);
      }
      expect(result.drafts).toEqual(given.drafts);
      expect(Array.map(result.drafts, (each) => each.category)).toEqual(["feature"]);
    }).pipe(
      Effect.provide(
        testing({
          answer: (_, question) =>
            question === "category" ? Option.some({ confidence: 0.9, label }) : Option.none(),
        }),
      ),
    ),
);

it.effect(
  "a draft a split replaces keeps its category verdict against the draft's own category",
  () =>
    Effect.gen(function* () {
      const given = Struct.evolve(base, { drafts: () => [draft("Refine")] });
      const result = yield* refineWith(given, defaults);
      const original = Array.filter(
        result.judgments,
        (j) =>
          j.question === "category" && j.target.kind === "draft" && j.target.title === "Refine",
      );
      expect(Array.map(original, (j) => j.verdict)).toEqual(["flag"]);
      expect(Array.map(original, (j) => j.message)).toEqual([expect.stringContaining("feature")]);
      expect(Array.map(result.drafts, (each) => each.title)).toEqual(["Refine a", "Refine b"]);
    }).pipe(
      Effect.provide(
        testing({
          answer: (title, question) =>
            question === "category"
              ? Option.some({ confidence: 0.9, label: "ui" })
              : tooLarge((asked) => asked === "Refine")(title, question),
          splitTask: halves,
        }),
      ),
    ),
);

it.effect("an unsure category is reported as unsure and the draft keeps its category", () =>
  Effect.gen(function* () {
    const given = Struct.evolve(base, { drafts: () => [draft("Refine")] });
    const result = yield* refineWith(given, defaults);
    expect(
      Array.map(
        Array.filter(result.judgments, (j) => j.question === "category"),
        (j) => j.verdict,
      ),
    ).toEqual(["unsure"]);
    expect(result.drafts).toEqual(given.drafts);
  }).pipe(Effect.provide(testing({}))),
);

it.effect("a section a person wrote is reported on and never split", () =>
  Effect.gen(function* () {
    const spec = pipe(
      SPEC,
      String.replace(
        "Refine the spec and drafts.",
        "<!-- human -->\n\nRefine the spec and drafts.",
      ),
    );
    const result = yield* refineWith(
      Struct.evolve(base, { spec: () => spec, specGenerated: () => true }),
      defaults,
    );
    const splits = yield* sectionSplitsOf;
    expect([splits, result.spec]).toEqual([[], spec]);
    expect(
      Option.map(
        sizeOf(result.judgments, "section", "spec.judging.checkpoints"),
        Struct.get("message"),
      ),
    ).toEqual(Option.some("size is too_large, 0.9; not split: a person wrote or edited it"));
  }).pipe(
    Effect.provide(
      testing({
        answer: tooLarge((title) => title === "Checkpoints"),
        splitSection: sectionHalves,
      }),
    ),
  ),
);

it.effect.prop(
  "when the spec was not generated, only the sections written in this run are judged",
  [
    Schema.Array(
      Schema.Literals(["spec.judging", "spec.judging.checkpoints", "spec.judging.verdicts"]),
    ),
  ],
  ([written]) =>
    Effect.gen(function* () {
      const result = yield* refineWith(
        Struct.evolve(base, { written: () => Array.map(written, specId) }),
        defaults,
      );
      const decided = yield* decidedOf;
      const judged = Array.dedupe(
        Array.filterMap(result.judgments, (judgment) =>
          judgment.target.kind === "section" ? Result.succeed(judgment.target.id) : Result.failVoid,
        ),
      );
      expect(Array.sort(judged, Order.String)).toEqual(
        Array.sort(Array.dedupe(written), Order.String),
      );
      expect(Array.length(decided)).toBe(Array.length(Array.dedupe(written)));
    }).pipe(Effect.provide(testing({}))),
  { arbitrary: { runs: 30 } },
);

it.effect("without TYPESAFE_API_KEY refine returns its input unchanged with no judgments", () =>
  Effect.gen(function* () {
    const given = Struct.evolve(base, {
      drafts: () => [draft("Refine")],
      specGenerated: () => true,
    });
    const result = yield* refine(given, defaults);
    const splits = yield* taskSplitsOf;
    expect(result).toEqual({ asked: [], drafts: given.drafts, judgments: [], spec: given.spec });
    expect(splits).toEqual([]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        scripted({ answer: tooLarge(), splitTask: halves }),
        ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
      ),
    ),
  ),
);

/** A file no generated draft names, which a split may add. */
const INVENTED = "packages/cli/src/invented-by-the-split.ts";

it.effect.prop(
  "the refined drafts keep every spec section, file and outside dependency of the drafts given and add no file, whatever a split returns",
  [
    Schema.Array(TaskDraft).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
    Schema.Boolean,
    Schema.Boolean,
    Schema.Boolean,
    Schema.Boolean,
  ],
  ([generated, dropSection, dropFile, dropDependency, addFile]) =>
    Effect.gen(function* () {
      const drafts = Array.dedupeWith(generated, (a, b) => a.title === b.title);
      const result = yield* refineWith(Struct.evolve(base, { drafts: () => drafts }), defaults);
      const splits = yield* taskSplitsOf;
      const kept = (field: (each: TaskDraft) => ReadonlyArray<string>) =>
        Array.every(Array.flatMap(drafts, field), (item) =>
          Array.some(result.drafts, (each) => Array.contains(field(each), item)),
        );
      // A dependency on another draft given is pointed at that draft's replacements when it is
      // split, so only a name outside the drafts has to come through as it was.
      const titles = Array.map(drafts, Struct.get("title"));
      const keptOutside = Array.every(
        Array.difference(Array.flatMap(drafts, Struct.get("dependsOn")), titles),
        (name) => Array.some(result.drafts, (each) => Array.contains(each.dependsOn, name)),
      );
      const added = Array.difference(
        Array.flatMap(result.drafts, Struct.get("files")),
        Array.flatMap(drafts, Struct.get("files")),
      );
      expect([kept(Struct.get("specSections")), kept(Struct.get("files"))]).toEqual([true, true]);
      expect([keptOutside, added]).toEqual([true, []]);
      expect(Array.length(splits)).toBe(Array.length(drafts));
    }).pipe(
      Effect.provide(
        testing({
          answer: tooLarge(),
          splitTask: (whole) =>
            Array.map(["a", "b"], (suffix) =>
              Struct.evolve(whole, {
                dependsOn: (names) => (dropDependency ? [] : names),
                files: (files) =>
                  Array.appendAll(
                    dropFile ? Array.drop(files, 1) : files,
                    addFile ? [INVENTED] : [],
                  ),
                specSections: (ids) =>
                  dropSection
                    ? Array.prepend(Array.tailNonEmpty(ids), specId("spec.unrelated"))
                    : ids,
                title: (title) => `${title} ${suffix}`,
              }),
            ),
        }),
      ),
    ),
  { arbitrary: { runs: 30 } },
);

it.effect("a draft that names a split section names its replacements instead", () =>
  Effect.gen(function* () {
    const result = yield* refineWith(
      Struct.evolve(base, { drafts: () => [draft("Refine")], specGenerated: () => true }),
      defaults,
    );
    expect(Array.map(result.drafts, Struct.get("specSections"))).toEqual([
      ["spec.judging.checkpoints-a", "spec.judging.checkpoints-b", "spec.judging.verdicts"],
    ]);
  }).pipe(
    Effect.provide(
      testing({
        answer: tooLarge((title) => title === "Checkpoints"),
        splitSection: sectionHalves,
      }),
    ),
  ),
);

it.effect("drafts split in the same round depend on each other's replacements", () =>
  Effect.gen(function* () {
    const result = yield* refineWith(
      Struct.evolve(base, {
        drafts: () => [
          draft("Store"),
          Struct.evolve(draft("Serve"), { dependsOn: () => ["Store"] }),
          Struct.evolve(draft("Show"), { dependsOn: () => ["Serve", "Store"] }),
        ],
      }),
      defaults,
    );
    expect(Array.map(result.drafts, (each) => [each.title, each.dependsOn])).toEqual([
      ["Store a", []],
      ["Store b", ["Store a"]],
      ["Serve a", ["Store a", "Store b"]],
      ["Serve b", ["Serve a"]],
      ["Show", ["Serve a", "Serve b", "Store a", "Store b"]],
    ]);
  }).pipe(
    Effect.provide(
      testing({
        answer: tooLarge((title) => title === "Store" || title === "Serve"),
        splitTask: (whole) =>
          Array.map(halves(whole), (half) =>
            String.endsWith(" a")(half.title)
              ? Struct.evolve(half, { dependsOn: () => whole.dependsOn })
              : half,
          ),
      }),
    ),
  ),
);

it.effect("routes a draft using the only executable catalog model and records its evidence", () => {
  const config = Schema.decodeSync(PrdddConfig)({
    routing: {
      catalog: {
        version: "v1",
        models: Array.map(["a", "b"], (name) => ({
          name,
          id: name + "-2026",
          provider: "p",
          routes: ["api"] as const,
          harnesses: ["codex"],
          reasoning: ["high"] as const,
          description: name,
          prices: [],
        })),
      },
      access: [{ provider: "p", route: "api", models: ["a"] }],
      harnesses: ["codex"],
    },
  });
  return Effect.gen(function* () {
    const result = yield* refineWith(Struct.assign(base, { drafts: [draft("Refine")] }), config);
    const judged = Array.filter(result.judgments, (j) => j.target.kind === "draft");
    expect(result.drafts[0]).toMatchObject({ model: "a", reasoning: "high" });
    expect(Array.map(judged, Struct.get("question"))).toEqual(
      expect.arrayContaining(["risk", "complexity", "reasoning"]),
    );
    expect(Array.some(judged, (j) => j.question === "model")).toBe(false);
    const routing = Array.findFirst(judged, (j) => j.question === "reasoning");
    expect(Option.getOrThrow(routing).recommendation).toMatchObject({
      modelId: "a-2026",
      applied: true,
    });
  }).pipe(
    Effect.provide(
      testing(
        {
          answer: (_, question) =>
            question === "reasoning"
              ? Option.some({ confidence: 1, label: "high" })
              : Option.none(),
        },
        config,
      ),
    ),
  );
});

it("records the history sample, costs and fallback choice in shadow mode", () => {
  const config = configOf({
    routing: {
      minTasks: 1,
      access: [{ route: "api", provider: "p", models: "all" }],
      harnesses: ["codex"],
      catalog: {
        version: "v1",
        models: [
          {
            name: "other",
            id: "other-v2",
            description: "",
            reasoning: ["high"],
            provider: "p",
            harnesses: ["codex"],
            routes: ["api"],
            prices: [],
          },
        ],
      },
    },
  });
  const task = {
    model: "planner",
    reasoning: "low" as const,
    category: "feature",
    id: TaskId.make("t2"),
    humanGate: { required: false, reasons: [] },
  };
  const attempt = Schema.decodeSync(Attempt)({
    task: "t1",
    n: 1,
    session: null,
    kind: "first",
    model: "other-v2",
    modelId: "other-v2",
    reasoning: "high",
    harness: { name: "codex", version: "1" },
    startedAt: "2026-01-01T00:00:00Z",
    endedAt: "2026-01-01T01:00:00Z",
    usage: { input: null, output: null, cachedInput: null, cacheWrite: null, reasoning: null },
    cost: 0.5,
    costSource: "reported",
    outcome: "verified",
    route: "api",
    failure: null,
  });
  const hash = Sha256Hex.make(String.repeat(64)("a"));
  const at = DateTime.makeUnsafe(0);
  const history = historyRoute(
    task,
    config.routing,
    [
      {
        id: attempt.task,
        category: "feature",
        attempts: [attempt],
        usageEvents: [],
        terminal: false,
      },
    ],
    0,
    at,
    hash,
  );
  expect(history.history?.selectedHarness).toBe("codex");
  expect(history.recommendation).toMatchObject({
    applied: false,
    model: "other",
    source: "history",
    alternative: { model: "planner", reasoning: "low" },
  });
  expect(history.history?.candidates).toMatchObject([{ tasks: 1, costPerVerified: 0.5 }]);
  expect(historyRoute(task, config.routing, [], 0, at, hash).message).toBe("no history in feature");
});

it("labels a subscription candidate's cost per verified task as API-equivalent", () => {
  const config = configOf({
    routing: {
      minTasks: 1,
      access: [{ route: "subscription", provider: "p", models: "all" }],
      harnesses: ["codex"],
      catalog: {
        version: "v1",
        models: [
          {
            name: "other",
            id: "other-v2",
            description: "",
            reasoning: ["high"],
            provider: "p",
            harnesses: ["codex"],
            routes: ["subscription"],
            prices: [
              {
                effective: "2025-01-01",
                source: "fixture",
                inputPerMTok: 1,
                cachedInputPerMTok: 0.5,
                outputPerMTok: 2,
              },
            ],
          },
        ],
      },
    },
  });
  const task = {
    model: "planner",
    reasoning: "low" as const,
    category: "feature",
    id: TaskId.make("t2"),
    humanGate: { required: false, reasons: [] },
  };
  const attempt = Schema.decodeSync(Attempt)({
    task: "t1",
    n: 1,
    session: null,
    kind: "first",
    model: "other-v2",
    modelId: "other-v2",
    reasoning: "high",
    harness: { name: "codex", version: "1" },
    startedAt: "2026-01-01T00:00:00Z",
    endedAt: "2026-01-01T01:00:00Z",
    usage: { input: 100000, output: 50000, cachedInput: 0, cacheWrite: null, reasoning: null },
    cost: null,
    costSource: "unknown",
    outcome: "verified",
    route: "subscription",
    failure: null,
  });
  const hash = Sha256Hex.make(String.repeat(64)("a"));
  const at = DateTime.makeUnsafe(0);
  const history = historyRoute(
    task,
    config.routing,
    [
      {
        id: attempt.task,
        category: "feature",
        attempts: [attempt],
        usageEvents: [],
        terminal: false,
      },
    ],
    0,
    at,
    hash,
  );
  // 100k input at $1 and 50k output at $2 per million: what the API would have charged, not a bill.
  expect(history.recommendation?.evidence).toEqual([
    "other (other-v2, high, codex): 1 tasks, 100% first pass, $0.20 API-equivalent per verified, 1 left out",
  ]);
});
