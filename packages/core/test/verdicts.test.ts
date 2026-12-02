import { Config, ProbabilityAnswer, RateAnswer, Reasoning, Unanswered } from "@prddd/contract";
import type { Verdict } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import {
  Array,
  DateTime,
  Number,
  Option,
  Order,
  Record,
  Result,
  Schema,
  String,
  Struct,
  pipe,
} from "effect";

import { activeJudge, recommend, routeOf, verdictOf, yesNoOf } from "../src/judging/verdicts.ts";

/** Thresholds as config decodes them: `pass` above `flag`, every number in [0, 1]. */
const Judge = Config.fields.judge;
const Unit = Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 }));
const ProbabilityQuestion = Schema.Literals([
  "buildable",
  "complete",
  "faithful",
  "inScope",
  "matches",
  "oneFeature",
  "ordered",
]);
const RatedQuestion = Schema.Literals(["size", "model", "reasoning"]);
const AnyRated = Schema.Literals(["size", "model", "reasoning", "category"]);
const AnyQuestion = Schema.Union([ProbabilityQuestion, RatedQuestion]);
const Routed = Schema.Struct({ model: Schema.NonEmptyString, reasoning: Reasoning });

/** From worst to best: a lower rank is a verdict nearer to `flag`. */
const RANK = { flag: 0, pass: 2, unsure: 1 } as const satisfies { readonly [V in Verdict]: number };
const byRank = Order.mapInput(Order.Number, (verdict: Verdict) => RANK[verdict]);

const sorted = (a: number, b: number): readonly [number, number] =>
  Order.isLessThanOrEqualTo(Order.Number)(a, b) ? [a, b] : [b, a];

/** An answer whose label has `probability` (none when undefined); its confidence is always 1, so a verdict that read it would be wrong. */
const rate = (label: string, probability: number | undefined): RateAnswer => ({
  confidence: 1,
  label,
  probabilities: probability === undefined ? {} : Record.singleton(label, probability),
});

it.prop(
  "raising a probability never lowers the verdict",
  [Judge, Schema.Finite, Schema.Finite, ProbabilityQuestion],
  ([judge, a, b, question]) => {
    const [low, high] = sorted(a, b);
    const at = (probability: number) => verdictOf(question, { probability }, judge).verdict;
    expect(Order.isLessThanOrEqualTo(byRank)(at(low), at(high))).toBe(true);
  },
);

it.prop(
  "a probability is judged against pass and flag",
  [Judge, ProbabilityQuestion],
  ([judge, question]) => {
    const at = (probability: number) => verdictOf(question, { probability }, judge).verdict;
    expect(at(judge.pass)).toBe("pass");
    expect(at(judge.flag)).toBe("unsure");
    expect(at(Number.sum(judge.pass, 1))).toBe("pass");
    expect(at(Number.subtract(judge.flag, 1))).toBe("flag");
  },
);

it.prop(
  "lowering a label's probability never turns a rate answer into a pass",
  [Judge, Schema.NonEmptyString, Unit, Unit, RatedQuestion, Schema.Boolean, Routed],
  ([judge, label, a, b, question, withTask, task]) => {
    const [low, high] = sorted(a, b);
    const at = (probability: number) =>
      verdictOf(question, rate(label, probability), judge, withTask ? task : undefined).verdict;
    expect(at(low) === "pass" ? at(high) : "pass").toBe("pass");
  },
);

it.prop(
  "a rate answer whose label is below minProbability, or has none, is unsure",
  [Judge, Schema.NonEmptyString, Unit, RatedQuestion, Routed],
  ([judge, label, confidence, question, task]) => {
    const below = Number.multiply(confidence, judge.minProbability);
    const unsure = (answer: RateAnswer) =>
      verdictOf(question, answer, judge, task).verdict === "unsure";
    expect(Number.isLessThan(below, judge.minProbability) ? unsure(rate(label, below)) : true).toBe(
      true,
    );
    expect(unsure(rate(label, undefined))).toBe(true);
  },
);

it.prop(
  "confidence is never read: only the probability of the label decides",
  [Judge, Schema.NonEmptyString, Unit, Schema.Finite, Schema.Finite, AnyRated, Routed],
  ([judge, label, probability, a, b, question, task]) => {
    const withConfidence = (confidence: number): RateAnswer => ({
      confidence,
      label,
      probabilities: Record.singleton(label, probability),
    });
    expect(verdictOf(question, withConfidence(a), judge, task)).toStrictEqual(
      verdictOf(question, withConfidence(b), judge, task),
    );
  },
);

it.prop(
  "a label's probability, not another label's, decides a rate answer",
  [Judge, Schema.NonEmptyString, Schema.NonEmptyString, Unit, RatedQuestion, Routed],
  ([judge, label, other, probability, question, task]) => {
    // The label has none while `other` has a probability: unsure whatever `other` holds.
    const answer: RateAnswer = {
      label: String.concat(label, other),
      probabilities: { [label]: Number.max(probability, judge.minProbability) },
    };
    expect(verdictOf(question, answer, judge, task).verdict).toBe("unsure");
  },
);

it.prop(
  "an unanswered decision is never a pass, and says why",
  [Judge, Unanswered, AnyQuestion, Schema.Boolean, Routed],
  ([judge, unanswered, question, withTask, task]) => {
    const { message, verdict } = verdictOf(
      question,
      unanswered,
      judge,
      withTask ? task : undefined,
    );
    expect(verdict).toBe("unsure");
    expect(message).toContain(unanswered.unanswered);
    expect(message).toContain(unanswered.description);
  },
);

it.prop(
  "an answer of the wrong kind for its question is unsure",
  [Judge, ProbabilityAnswer, RateAnswer, ProbabilityQuestion, RatedQuestion],
  ([judge, probability, rated, probabilityQuestion, ratedQuestion]) => {
    expect(verdictOf(ratedQuestion, probability, judge).verdict).toBe("unsure");
    expect(verdictOf(probabilityQuestion, rated, judge).verdict).toBe("unsure");
  },
);

it.prop(
  "size passes only a confident right and names the label of a flag",
  [Judge, Schema.Literals(["too_small", "right", "too_large"]), Unit],
  ([judge, label, spread]) => {
    const confidence = Number.sum(
      judge.minProbability,
      Number.multiply(spread, Number.subtract(1, judge.minProbability)),
    );
    const { message, verdict } = verdictOf("size", rate(label, confidence), judge);
    expect(verdict).toBe(label === "right" ? "pass" : "flag");
    expect(String.includes(label)(message)).toBe(true);
  },
);

it.prop(
  "a confident model or reasoning answer passes, and flags when it differs from the task",
  [Judge, Schema.NonEmptyString, Routed, Unit, Schema.Literals(["model", "reasoning"])],
  ([judge, label, task, spread, question]) => {
    const confidence = Number.sum(
      judge.minProbability,
      Number.multiply(spread, Number.subtract(1, judge.minProbability)),
    );
    const answer = rate(label, confidence);
    expect(verdictOf(question, answer, judge).verdict).toBe("pass");
    expect(verdictOf(question, answer, judge, task).verdict).toBe(
      task[question] === label ? "pass" : "flag",
    );
    expect(verdictOf(question, rate(task[question], confidence), judge, task).verdict).toBe("pass");
  },
);

const confidentOf = (judge: { readonly minProbability: number }, spread: number) =>
  Number.sum(
    judge.minProbability,
    Number.multiply(spread, Number.subtract(1, judge.minProbability)),
  );

it.prop(
  "a confident category equal to the task's passes and a different one flags with both named",
  [Judge, Schema.NonEmptyString, Schema.NonEmptyString, Routed, Unit],
  ([judge, label, category, routed, spread]) => {
    const confidence = confidentOf(judge, spread);
    const task = { ...routed, category };
    const same = verdictOf("category", rate(category, confidence), judge, task);
    expect(same.verdict).toBe("pass");
    const other = verdictOf("category", rate(label, confidence), judge, task);
    expect(other.verdict).toBe(label === category ? "pass" : "flag");
    if (label !== category) {
      expect(other.message).toContain(label);
      expect(other.message).toContain(category);
    }
  },
);

it.prop(
  "a category answer for a task with none, or with no task, is unsure and names the label",
  [Judge, Schema.NonEmptyString, Routed, Unit],
  ([judge, label, routed, spread]) => {
    const answer = rate(label, confidentOf(judge, spread));
    const none = verdictOf("category", answer, judge, routed);
    expect(none.verdict).toBe("unsure");
    expect(none.message).toContain(label);
    expect(verdictOf("category", answer, judge).verdict).toBe("unsure");
  },
);

it.prop(
  "a category answer below minProbability is unsure whatever the task's category is",
  [Judge, Schema.NonEmptyString, Schema.NonEmptyString, Routed, Unit],
  ([judge, label, category, routed, fraction]) => {
    const below = Number.multiply(fraction, judge.minProbability);
    expect(
      Number.isLessThan(below, judge.minProbability)
        ? verdictOf("category", rate(label, below), judge, { ...routed, category }).verdict
        : "unsure",
    ).toBe("unsure");
  },
);

const Answer = Schema.Union([RateAnswer, ProbabilityAnswer, Unanswered]);
const Names = Schema.NonEmptyArray(Schema.NonEmptyString);

/** The names as `judge.models`, with a description each. */
const modelsOf = (names: Array.NonEmptyReadonlyArray<string>) =>
  Record.fromIterableWith(names, (name) => [name, `use ${name}`] as const);

/** A rate answer that is confident under `judge`. */
const confident = (
  judge: { readonly minProbability: number },
  label: string,
  confidence: number,
): RateAnswer => rate(label, Order.max(Order.Number)(confidence, judge.minProbability));

it.prop(
  "routeOf never returns a model that is not in judge.models",
  [
    Judge,
    Names,
    Schema.Int.check(Schema.isBetween({ maximum: 99, minimum: 0 })),
    Schema.Boolean,
    Schema.Boolean,
    Unit,
    Answer,
    Reasoning,
    Answer,
  ],
  ([judge, names, pick, answerListed, plannerListed, confidence, any, reasoning, anyReasoning]) => {
    const models = modelsOf(names);
    const listed = pipe(
      Array.get(names, Number.remainder(pick, Array.length(names))),
      Option.getOrElse(() => Array.headNonEmpty(names)),
    );
    // Labels no name can equal: longer than every name.
    const joined = Array.join(names, "|");
    const planner = plannerListed ? listed : String.concat(joined, "?");
    const thresholds = { ...judge, models };
    const returnsListed = (answers: Parameters<typeof routeOf>[0]) =>
      Option.match(routeOf(answers, { model: planner, reasoning }, thresholds).model.value, {
        onNone: () => true,
        onSome: (model) => Record.has(models, model),
      });

    // A confident answer, in the config or not.
    const confidentRoute = routeOf(
      {
        model: confident(judge, answerListed ? listed : String.concat(joined, "!"), confidence),
        reasoning: confident(judge, "none of them", confidence),
      },
      { model: planner, reasoning },
      thresholds,
    );
    expect(returnsListed({ model: confident(judge, listed, confidence), reasoning: any })).toBe(
      true,
    );
    expect(confidentRoute.model.source).toBe(answerListed ? "judge" : "planner");
    expect(confidentRoute.model.value).toStrictEqual(
      answerListed || plannerListed ? Option.some(answerListed ? listed : planner) : Option.none(),
    );
    // Whatever the answers are, including none.
    expect(returnsListed({ model: any, reasoning: anyReasoning })).toBe(true);
    expect(confidentRoute.reasoning.value).toStrictEqual(Option.some(reasoning));
  },
);

it.prop(
  "routeOf takes a confident answer and keeps the planner's value otherwise",
  [Judge, Names, Names, Unit, Reasoning, Reasoning],
  ([judge, planned, chosen, confidence, plannedReasoning, chosenReasoning]) => {
    // Jev's model is one the config names; the planner's is one it names too.
    const models = modelsOf(Array.appendAll(planned, chosen));
    const planner = Array.headNonEmpty(planned);
    const jev = Array.headNonEmpty(chosen);
    const thresholds = { ...judge, models };
    const sure = routeOf(
      { model: confident(judge, jev, confidence), reasoning: confident(judge, chosenReasoning, 1) },
      { model: planner, reasoning: plannedReasoning },
      thresholds,
    );
    expect(sure.model).toMatchObject({ source: "judge", value: Option.some(jev), verdict: "pass" });
    expect(sure.reasoning).toMatchObject({
      source: "judge",
      value: Option.some(chosenReasoning),
      verdict: "pass",
    });

    // No confidence is always doubtful; so is half of `minProbability` when that is above zero.
    const doubtful = Number.isGreaterThan(judge.minProbability, 0)
      ? rate(jev, Number.multiply(judge.minProbability, 0.5))
      : rate(jev, undefined);
    const doubtfulReasoning = rate(
      chosenReasoning,
      Option.getOrUndefined(Record.get(doubtful.probabilities, jev)),
    );
    const unsure = routeOf(
      { model: doubtful, reasoning: doubtfulReasoning },
      { model: planner, reasoning: plannedReasoning },
      thresholds,
    );
    expect(unsure.model).toMatchObject({
      source: "planner",
      value: Option.some(planner),
      verdict: "unsure",
    });
    expect(unsure.reasoning).toMatchObject({
      source: "planner",
      value: Option.some(plannedReasoning),
      verdict: "unsure",
    });
  },
);

const YES_NO_RANK = { no: 0, unsure: 1, yes: 2 } as const;
const byYesNo = Order.mapInput(
  Order.Number,
  (answer: "no" | "unsure" | "yes") => YES_NO_RANK[answer],
);

it.prop(
  "raising a probability never lowers its yes-or-no reading",
  [Judge, Schema.Finite, Schema.Finite],
  ([judge, a, b]) => {
    const [low, high] = sorted(a, b);
    const at = (probability: number) => yesNoOf(Result.succeed({ probability }), judge);
    expect(Order.isLessThanOrEqualTo(byYesNo)(at(low), at(high))).toBe(true);
  },
);

it.prop("a probability reads yes at pass, no below flag and unsure between", [Judge], ([judge]) => {
  const at = (probability: number) => yesNoOf(Result.succeed({ probability }), judge);
  expect(at(judge.pass)).toBe("yes");
  expect(at(Number.sum(judge.pass, 1))).toBe("yes");
  expect(at(judge.flag)).toBe("unsure");
  expect(at(Number.subtract(judge.flag, 1))).toBe("no");
});

it.prop(
  "an unanswered decision reads unsure, whatever the reason",
  [Judge, Schema.Literals(["Missing", "Refused", "Invalid", "NoDistribution"]), Schema.String],
  ([judge, reason, description]) => {
    expect(yesNoOf(Result.fail({ _tag: "Unanswered", description, reason }), judge)).toBe("unsure");
  },
);

it("separable reports splitting at a yes, reordering at a no and the hotspot alone between", () => {
  const thresholds = Schema.decodeSync(Judge)({});
  const verdict = (probability: number) => verdictOf("separable", { probability }, thresholds);
  expect(verdict(1)).toMatchObject({ verdict: "flag" });
  expect(String.startsWith("split the file")(verdict(1).message)).toBe(true);
  expect(verdict(0)).toMatchObject({ verdict: "flag" });
  expect(String.startsWith("reorder the work")(verdict(0).message)).toBe(true);
  const between = (thresholds.flag + thresholds.pass) / 2;
  expect(verdict(between)).toMatchObject({ verdict: "unsure" });
  expect(String.startsWith("a hotspot")(verdict(between).message)).toBe(true);
});

it("recommends only accessible models and keeps an unvalidated choice advisory", () => {
  const config = Schema.decodeSync(Config)({
    judge: { automaticRouting: false },
    routing: {
      catalog: {
        version: "2026-11",
        models: [
          {
            name: "available",
            id: "model-1",
            provider: "p",
            routes: ["api"],
            harnesses: ["codex"],
            reasoning: ["high"],
            description: "available",
            prices: [],
          },
          {
            name: "missing",
            id: "model-2",
            provider: "p",
            routes: ["subscription"],
            harnesses: ["codex"],
            reasoning: ["high"],
            description: "unavailable",
            prices: [],
          },
        ],
      },
      access: [{ provider: "p", route: "api", models: "all" }],
      harnesses: ["codex"],
    },
  });
  const answers = {
    model: { label: "missing", probabilities: { missing: 1 } },
    reasoning: { label: "high", probabilities: { high: 1 } },
  };
  const draft = { model: "planner", reasoning: "low" as const };
  const at = DateTime.makeUnsafe("2026-11-29");
  expect(recommend(draft, answers, config, at, [])).toMatchObject({
    model: "available",
    applied: false,
  });
  const validated = { ...config, judge: { ...config.judge, automaticRouting: true } };
  expect(recommend(draft, answers, validated, at, [])).toMatchObject({
    model: "available",
    applied: true,
  });
  expect(
    recommend(
      draft,
      { ...answers, reasoning: { label: "low", probabilities: { low: 1 } } },
      validated,
      at,
      [],
    ),
  ).toMatchObject({ applied: false });
  // A rubric score that names its levels routes as the same rating does.
  expect(
    recommend(
      draft,
      { ...answers, reasoning: { ...answers.reasoning, max: 3, min: 0, score: 2 } },
      validated,
      at,
      [],
    ),
  ).toMatchObject({ applied: true, model: "available" });
});

it("accepts a zero-rate API within a ceiling and explains unknown cost and speed", () => {
  const card = {
    effective: "2026-01-01",
    source: "card",
    inputPerMTok: 0,
    cachedInputPerMTok: 0,
    cacheWritePerMTok: 0,
    outputPerMTok: 0,
  };
  const withPrice = (inputPerMTok: number) =>
    Schema.decodeSync(Config)({
      routing: {
        catalog: {
          version: "v1",
          models: [
            {
              id: "single",
              name: "single",
              provider: "p",
              description: "",
              routes: ["api"],
              harnesses: ["codex"],
              reasoning: ["high"],
              prices: [{ ...card, inputPerMTok }],
            },
          ],
        },
        access: [{ provider: "p", route: "api", models: "all" }],
        harnesses: ["codex"],
        prefer: { ceilingUsd: 0, faster: true },
      },
    });
  const pick = (inputPerMTok: number) =>
    recommend(
      { model: "single", reasoning: "high" },
      {
        model: { label: "single", probabilities: { single: 1 } },
        reasoning: { label: "high", probabilities: { high: 1 } },
      },
      withPrice(inputPerMTok),
      DateTime.makeUnsafe("2026-11-29"),
      [],
    );
  expect(pick(0)).toMatchObject({
    applied: true,
    uncertainties: ["no timing evidence to evaluate faster completion"],
  });
  expect(pick(1)).toMatchObject({
    applied: false,
    uncertainties: expect.arrayContaining([expect.stringContaining("cost cannot be bounded")]),
  });
});

/** A scale's `min`, its width above it, and where on it a score falls, as a fraction. */
const Scale = Schema.Struct({
  fraction: Unit,
  min: Schema.Finite.check(Schema.isBetween({ maximum: 100, minimum: -100 })),
  width: Schema.Finite.check(Schema.isBetween({ maximum: 100, minimum: 0.5 })),
});

it.prop(
  "a rubric score is read against the thresholds after scaling it to [0, 1]",
  [Judge, Scale, ProbabilityQuestion],
  ([judge, { fraction, min, width }, question]) => {
    const max = Number.sum(min, width);
    const score = Number.sum(min, Number.multiply(fraction, width));
    const scaled = pipe(
      Number.divide(Number.subtract(score, min), Number.subtract(max, min)),
      Option.getOrElse(() => 0),
      Number.clamp({ maximum: 1, minimum: 0 }),
    );
    const read = verdictOf(question, { max, min, score }, judge);
    expect(read.verdict).toBe(verdictOf(question, { probability: scaled }, judge).verdict);
    expect(read.message).toContain("score");
    expect(read.message).not.toContain("probability");
  },
);

it.prop(
  "a rubric score on a scale with no width, or on a question that is not a probability, is unsure",
  [Judge, Schema.Finite, AnyRated],
  ([judge, score, question]) => {
    expect(verdictOf("inScope", { max: 3, min: 3, score }, judge).verdict).toBe("unsure");
    expect(verdictOf(question, { max: 2, min: 0, score: 1 }, judge).verdict).toBe("unsure");
  },
);

it.prop(
  "a rubric score that names its levels is read as the rating of those levels",
  [Judge, Schema.Literals(["too_small", "right", "too_large"]), Unit],
  ([judge, label, spread]) => {
    const confidence = Number.sum(
      judge.minProbability,
      Number.multiply(spread, Number.subtract(1, judge.minProbability)),
    );
    const rated = rate(label, confidence);
    const scored = {
      label: rated.label,
      max: 2,
      min: 0,
      probabilities: rated.probabilities,
      score: 1,
    };
    const read = verdictOf("size", scored, judge);
    expect(read.verdict).toBe(label === "right" ? "pass" : "flag");
    expect(String.includes(label)(read.message)).toBe(true);
  },
);

it.prop(
  "a choice's score is never read as the probability of a yes-or-no question",
  [Judge, Unit, ProbabilityQuestion, Schema.NonEmptyString],
  ([judge, value, question, label]) => {
    const choice: RateAnswer = {
      label,
      probabilities: Record.singleton(label, value),
      scoreKind: "score",
    };
    expect(verdictOf(question, choice, judge).verdict).toBe("unsure");
    expect(
      verdictOf(question, Struct.assign(choice, { scoreKind: "probability" as const }), judge)
        .verdict,
    ).toBe("unsure");
  },
);

it.prop(
  "a choice's score counts when it reaches minProbability, and the message calls it a score",
  [Judge, Unit],
  ([judge, value]) => {
    const choice: RateAnswer = {
      label: "sonnet",
      probabilities: { sonnet: value },
      scoreKind: "score",
    };
    const read = verdictOf("model", choice, judge);
    expect(read.verdict).toBe(value >= judge.minProbability ? "pass" : "unsure");
    if (read.verdict === "unsure") {
      expect(read.message).toContain("score");
      expect(read.message).not.toContain("probability " + value);
    }
  },
);

it.prop(
  "the active judge settings are the provider's own, and are never copied between providers",
  [Judge],
  ([judge]) => {
    expect(activeJudge(Struct.assign(judge, { provider: "typesafe" as const }))).toEqual(
      Struct.assign(judge, { provider: "typesafe" as const }),
    );
    const openai = activeJudge(Struct.assign(judge, { provider: "openai" as const }));
    expect(openai).toMatchObject(
      Struct.pick(judge.openai, ["automaticRouting", "flag", "minProbability", "model", "pass"]),
    );
    expect(activeJudge(openai)).toEqual(openai);
    // The same answer is read against each provider's own thresholds.
    const at = (probability: number, settings: typeof judge) =>
      verdictOf("inScope", { probability }, settings).verdict;
    const between = Number.divide(Number.sum(judge.openai.pass, judge.openai.flag), 2);
    const probability = Option.getOrElse(between, () => 0);
    expect(at(probability, openai)).toBe(
      probability >= judge.openai.pass
        ? "pass"
        : probability < judge.openai.flag
          ? "flag"
          : "unsure",
    );
  },
);
