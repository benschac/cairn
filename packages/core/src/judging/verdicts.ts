import { ProbabilityAnswer, RateAnswer, Reasoning, ScoreAnswer, Unanswered } from "@prddd/contract";
import { eligibleOf, priceOf } from "../catalog.ts";
import type {
  CatalogModel,
  Recommendation,
  Config,
  Judgment,
  JudgmentQuestion,
  ManifestTask,
  Verdict,
} from "@prddd/contract";
import {
  Array,
  type DateTime,
  Order,
  Match,
  Number,
  Option,
  Predicate,
  Record,
  Result,
  Schema,
  Struct,
  pipe,
} from "effect";
import type { Decision } from "effect/ai";

/**
 * The judge settings of the provider that answers (`spec.judging.openai-decisions`): for `openai`,
 * `judge.openai`'s model, thresholds and automatic routing stand in for the top-level ones, which are
 * TypeSafe's. Thresholds are never copied from one provider to the other. Applying it twice gives
 * the same settings.
 */
export const activeJudge = (judge: Config["judge"]): Config["judge"] =>
  Match.value(judge.provider).pipe(
    Match.when("typesafe", () => judge),
    Match.when("openai", () =>
      Struct.assign(
        judge,
        Struct.pick(judge.openai, ["automaticRouting", "flag", "minProbability", "model", "pass"]),
      ),
    ),
    Match.exhaustive,
  );

/** What the decision model answered to one question, as `judgments.json` stores it. */
export type Answer = Judgment["answer"];

/** The thresholds `verdictOf` reads: `judge.pass`, `judge.flag` and `judge.minProbability`. */
export type Thresholds = Pick<Config["judge"], "flag" | "minProbability" | "pass">;

/** `routeOf` also reads `judge.models`, the only models it may return. */
export type RouteThresholds = Thresholds & Pick<Config["judge"], "models">;

/** A verdict and the sentence that says why (`spec.judging.verdicts`). */
export interface Verdicted {
  readonly message: string;
  readonly verdict: Verdict;
}

/** The part of a manifest task `verdictOf` compares a `model`, `reasoning` or `category` answer with. */
export type RoutedTask = Pick<ManifestTask, "category" | "model" | "reasoning">;

const isUnanswered = Schema.is(Unanswered);
const isRate = Schema.is(RateAnswer);
const isProbability = Schema.is(ProbabilityAnswer);
const isScore = Schema.is(ScoreAnswer);
const isReasoning = Schema.is(Reasoning);

const unsure = (message: string): Verdicted => ({ message, verdict: "unsure" });

/**
 * An answer as a rating of labelled levels, when it is one: a `RateAnswer` as it is, and a rubric
 * score that came with its levels' labels and scores as a rating of `"score"`s. A score with no
 * labels, an unanswered decision and a probability are not ratings.
 */
export const ratedOf = (answer: Answer): Option.Option<RateAnswer> =>
  isScore(answer)
    ? Option.all({
        label: Option.fromUndefinedOr(answer.label),
        probabilities: Option.fromUndefinedOr(answer.probabilities),
      }).pipe(
        Option.map(({ label, probabilities }) => ({
          ...(Predicate.isUndefined(answer.confidence) ? {} : { confidence: answer.confidence }),
          label,
          probabilities,
          scoreKind: "score" as const,
        })),
      )
    : isRate(answer)
      ? Option.some(answer)
      : Option.none();

/**
 * How each question is answered: a probability, the `separable` probability, a rating
 * that is judged, or a choice.
 */
const KIND = {
  history: "evidence",
  risk: "evidence",
  complexity: "evidence",
  buildable: "probability",
  built: "probability",
  category: "choice",
  complete: "probability",
  faithful: "probability",
  inScope: "probability",
  matches: "probability",
  model: "choice",
  oneFeature: "probability",
  ordered: "probability",
  reasoning: "choice",
  size: "size",
  separable: "separable",
} as const satisfies {
  readonly [Q in JudgmentQuestion]: "choice" | "probability" | "separable" | "size" | "evidence";
};

/**
 * A rubric score read against the provider's own thresholds, after scaling it to [0, 1]: `pass` at
 * or above `pass`, `flag` below `flag`, `unsure` between. A scale with no width cannot be scaled,
 * so its score is `unsure`.
 */
const scoreVerdict = (answer: ScoreAnswer, { flag, pass }: Thresholds): Verdicted => {
  const named = `score ${answer.score} on ${answer.min} to ${answer.max}`;
  return Option.match(
    Number.divide(
      Number.subtract(answer.score, answer.min),
      Number.subtract(answer.max, answer.min),
    ),
    {
      onNone: () => unsure(`${named} has no scale to read it on`),
      onSome: (position) => {
        const scaled = Number.clamp(position, { maximum: 1, minimum: 0 });
        return Number.isGreaterThanOrEqualTo(scaled, pass)
          ? { message: `${named}, ${scaled} scaled, is at or above pass ${pass}`, verdict: "pass" }
          : Number.isLessThan(scaled, flag)
            ? { message: `${named}, ${scaled} scaled, is below flag ${flag}`, verdict: "flag" }
            : unsure(`${named}, ${scaled} scaled, is between flag ${flag} and pass ${pass}`);
      },
    },
  );
};

const probabilityVerdict = (answer: ProbabilityAnswer, { flag, pass }: Thresholds): Verdicted =>
  Number.isGreaterThanOrEqualTo(answer.probability, pass)
    ? { message: `probability ${answer.probability} is at or above pass ${pass}`, verdict: "pass" }
    : Number.isLessThan(answer.probability, flag)
      ? { message: `probability ${answer.probability} is below flag ${flag}`, verdict: "flag" }
      : unsure(`probability ${answer.probability} is between flag ${flag} and pass ${pass}`);

/**
 * Whether a hotspot's tasks change parts of the file that do not depend on each other: a yes
 * reports "split the file" and a no "reorder the work", both as a `flag`; between them the hotspot
 * is reported alone, `unsure`.
 */
const separableVerdict = (answer: ProbabilityAnswer, { flag, pass }: Thresholds): Verdicted =>
  Number.isGreaterThanOrEqualTo(answer.probability, pass)
    ? {
        message: `split the file: probability ${answer.probability} is at or above pass ${pass}`,
        verdict: "flag",
      }
    : Number.isLessThan(answer.probability, flag)
      ? {
          message: `reorder the work: probability ${answer.probability} is below flag ${flag}`,
          verdict: "flag",
        }
      : unsure(
          `a hotspot: probability ${answer.probability} is between flag ${flag} and pass ${pass}`,
        );

/** The probability of the answer's own label; none when the answer gives the label none. */
const labelProbability = (answer: RateAnswer): Option.Option<number> =>
  Record.get(answer.probabilities, answer.label);

/** The probability of the answer's label when it is at or above `minProbability`; none when low or missing. */
const probabilityOf = (answer: RateAnswer, { minProbability }: Thresholds): Option.Option<number> =>
  pipe(labelProbability(answer), Option.filter(Number.isGreaterThanOrEqualTo(minProbability)));

/** What a rating's numbers are called: OpenAI's choice scores are never called probabilities. */
const nounOf = (answer: RateAnswer) => (answer.scoreKind === "score" ? "score" : "probability");

const lowProbability = (answer: RateAnswer, { minProbability }: Thresholds): Verdicted =>
  unsure(
    Option.match(labelProbability(answer), {
      onNone: () => `${answer.label} came with no ${nounOf(answer)}`,
      onSome: (probability) =>
        `${answer.label} has ${nounOf(answer)} ${probability}, below minProbability ${minProbability}`,
    }),
  );

const sizeVerdict = (answer: RateAnswer, thresholds: Thresholds): Verdicted =>
  Option.match(probabilityOf(answer, thresholds), {
    onNone: () => lowProbability(answer, thresholds),
    onSome: (probability) =>
      answer.label === "right"
        ? { message: `size is right, ${probability}`, verdict: "pass" }
        : { message: `size is ${answer.label}, ${probability}`, verdict: "flag" },
  });

/**
 * A `model`, `reasoning` or `category` answer: `pass` when confident, `flag` when it differs from
 * the task's. A `category` with nothing to compare, because the task has none (the manifest's older
 * tasks) or there is no task, is `unsure` with the label in the message.
 */
const choiceVerdict = (
  question: "category" | "model" | "reasoning",
  answer: RateAnswer,
  thresholds: Thresholds,
  task: Option.Option<RoutedTask>,
): Verdicted =>
  Option.match(probabilityOf(answer, thresholds), {
    onNone: () => lowProbability(answer, thresholds),
    onSome: (probability) =>
      pipe(
        task,
        Option.flatMapNullishOr((routed) => routed[question]),
        Option.match({
          onNone: () =>
            question === "category"
              ? unsure(
                  `category ${answer.label}, ${probability}; the task has no category to compare`,
                )
              : {
                  message: `${question} ${answer.label}, ${probability}`,
                  verdict: "pass" as const,
                },
          onSome: (current) =>
            current === answer.label
              ? {
                  message: `${question} ${answer.label}, ${probability}`,
                  verdict: "pass" as const,
                }
              : {
                  message: `${question} ${answer.label} differs from the manifest's ${current}, ${probability}`,
                  verdict: "flag" as const,
                },
        }),
      ),
  });

const wrongShape = (question: JudgmentQuestion): Verdicted =>
  unsure(`the answer is not the kind ${question} asks for`);

/**
 * What an answer means (`spec.judging.verdicts`). Pure.
 *
 * - A probability: `pass` at or above `pass`, `flag` below `flag`, `unsure` between.
 *   `separable` reports an action either way: `flag` with "split the file" at or above `pass`,
 *   `flag` with "reorder the work" below `flag`, `unsure` with the hotspot alone between.
 * - `size`: `unsure` when its label's probability is below `minProbability`; otherwise `pass` for `right` and `flag` for the
 *   other labels, named in the message.
 * - `model` and `reasoning` choose rather than judge: `unsure` when the label's probability is
 *   below `minProbability`, `pass` above it. With `task`, a confident label that differs from the task's value is a `flag`.
 * - `category` is the same, except a task with no category, or no `task`, gives `unsure` with the
 *   label in the message: the manifest's older tasks have none and must not all flag.
 * - An unanswered decision, or an answer of the wrong kind for the question, is `unsure`.
 */
export const verdictOf = (
  question: JudgmentQuestion,
  outcome: Answer,
  thresholds: Thresholds,
  task?: RoutedTask,
): Verdicted =>
  Match.value(outcome).pipe(
    Match.when(isUnanswered, ({ description, unanswered }) =>
      unsure(`${unanswered}: ${description}`),
    ),
    Match.when(isScore, (answer) =>
      Match.value(KIND[question]).pipe(
        Match.when("probability", () => scoreVerdict(answer, thresholds)),
        Match.orElse(() =>
          Option.match(ratedOf(answer), {
            onNone: () => wrongShape(question),
            onSome: (rated) => verdictOf(question, rated, thresholds, task),
          }),
        ),
      ),
    ),
    Match.when(isRate, (answer) =>
      Match.value(KIND[question]).pipe(
        Match.when("evidence", () =>
          Option.match(probabilityOf(answer, thresholds), {
            onNone: () => lowProbability(answer, thresholds),
            onSome: (p): Verdicted => ({
              verdict: "pass",
              message: `${question} ${answer.label}, ${p}`,
            }),
          }),
        ),
        Match.when("size", () => sizeVerdict(answer, thresholds)),
        Match.when("choice", () =>
          choiceVerdict(
            question === "model" || question === "category" ? question : "reasoning",
            answer,
            thresholds,
            Option.fromUndefinedOr(task),
          ),
        ),
        Match.when("probability", () => wrongShape(question)),
        Match.when("separable", () => wrongShape(question)),
        Match.exhaustive,
      ),
    ),
    Match.when(isProbability, (answer) =>
      Match.value(KIND[question]).pipe(
        Match.when("probability", () => probabilityVerdict(answer, thresholds)),
        Match.when("separable", () => separableVerdict(answer, thresholds)),
        Match.orElse(() => wrongShape(question)),
      ),
    ),
    Match.exhaustive,
  );

/**
 * The value `routeOf` picked, where it came from, and whether Jev was sure. `value` is none only
 * for a model: the planner's model is not in `judge.models` and Jev gave no usable one, so there
 * is no configured model to return and the caller keeps the draft as it is.
 */
export interface Route<A> {
  readonly message: string;
  readonly source: "judge" | "planner";
  readonly value: Option.Option<A>;
  readonly verdict: "pass" | "unsure";
}

const routeFor = <A extends string>(
  question: "model" | "reasoning",
  answer: Answer,
  planner: string,
  thresholds: Thresholds,
  parse: (label: string) => Option.Option<A>,
  kept: Option.Option<A>,
): Route<A> => {
  const { message, verdict } = verdictOf(question, answer, thresholds);
  const keep = (why: string): Route<A> => ({
    message: Option.isSome(kept)
      ? `${why}; kept the planner's ${planner}`
      : `${why}; the planner's ${planner} is not in judge.models, so no ${question} is chosen`,
    source: "planner",
    value: kept,
    verdict: "unsure",
  });
  // A confident answer passes only as a rating, so `pass` and a label go together.
  return Option.match(
    verdict === "pass" ? Option.map(ratedOf(answer), Struct.get("label")) : Option.none(),
    {
      onNone: () => keep(message),
      onSome: (label) =>
        Option.match(parse(label), {
          onNone: () => keep(`${label} is not a ${question} the plan can use`),
          onSome: (value) => ({
            message,
            source: "judge",
            value: Option.some(value),
            verdict: "pass",
          }),
        }),
    },
  );
};

const reasoningLabel = (label: string) => Option.liftPredicate(label, isReasoning);

/**
 * The model and reasoning to use (`spec.judging.verdicts`). Pure. A confident answer gives Jev's
 * label and `pass`; a low-probability, unanswered or unusable one keeps the planner's value and
 * gives `unsure`. A label outside `judge.models`, or that is no reasoning level, is unusable.
 * The planner's model is kept only when `judge.models` names it: otherwise `model.value` is none,
 * so `routeOf` never returns a model the config does not name. `reasoning.value` is always some.
 */
export const routeOf = (
  answers: { readonly model: Answer; readonly reasoning: Answer },
  draft: { readonly model: string; readonly reasoning: Reasoning },
  thresholds: RouteThresholds,
): { readonly model: Route<string>; readonly reasoning: Route<Reasoning> } => {
  const listed = (label: string) =>
    Option.liftPredicate(label, (name) => Record.has(thresholds.models, name));
  return {
    model: routeFor("model", answers.model, draft.model, thresholds, listed, listed(draft.model)),
    reasoning: routeFor(
      "reasoning",
      answers.reasoning,
      draft.reasoning,
      thresholds,
      reasoningLabel,
      Option.some(draft.reasoning),
    ),
  };
};

/** A yes-or-no question as code acts on it. */
export type YesNo = "no" | "unsure" | "yes";

/**
 * Reads a probability outcome (`spec.judging.asking-during-planning`): `yes` at or above
 * `judge.pass`, `no` below `judge.flag`, and `unsure` between them or when the decision went
 * unanswered. Pure.
 */
export const yesNoOf = (
  outcome: Decision.Outcome<Decision.Probability>,
  { flag, pass }: Pick<Thresholds, "flag" | "pass">,
): YesNo =>
  Result.match(outcome, {
    onFailure: (): YesNo => "unsure",
    onSuccess: ({ probability }): YesNo =>
      Number.isGreaterThanOrEqualTo(probability, pass)
        ? "yes"
        : Number.isLessThan(probability, flag)
          ? "no"
          : "unsure",
  });

export const policyOf = ({ subscriptionsFirst, ceilingUsd, faster }: Config["routing"]["prefer"]) =>
  Array.join(
    Array.getSomes([
      Option.some(subscriptionsFirst ? "subscriptions first" : "all routes"),
      Option.some(ceilingUsd === undefined ? "no ceiling" : `ceiling $${ceilingUsd}`),
      faster ? Option.some("prefer faster completion") : Option.none(),
    ]),
    ", ",
  );

/** Rank only executable choices. Unit prices cannot establish an upper bound on unknown token usage. */
export const recommend = (
  draft: Pick<RoutedTask, "model" | "reasoning">,
  answers: { readonly model: Answer; readonly reasoning: Answer },
  config: Pick<Config, "routing" | "judge">,
  at: DateTime.Utc,
  evidence: ReadonlyArray<string>,
): Recommendation | undefined => {
  const { routing } = config;
  const judge = activeJudge(config.judge);
  const models = eligibleOf(routing.catalog, routing.access, routing.harnesses);
  const answer = answers.model;
  const rating = answers.reasoning;
  const only = Array.length(models) === 1;
  const rated = ratedOf(answer);
  const reasonRated = ratedOf(rating);
  const label = Option.match(rated, { onNone: () => draft.model, onSome: Struct.get("label") });
  const reasoning = Option.getOrElse(
    Option.filter(Option.map(reasonRated, Struct.get("label")), isReasoning),
    () => draft.reasoning,
  );
  const probabilities = Option.match(rated, {
    onNone: () => ({}),
    onSome: Struct.get("probabilities"),
  });
  const score = (model: CatalogModel) =>
    Option.getOrElse(Record.get(probabilities, model.name), () => 0);
  const subscription = (model: CatalogModel) =>
    Array.some(
      routing.access ?? [],
      (grant) =>
        grant.route === "subscription" &&
        Array.isReadonlyArrayNonEmpty(
          eligibleOf(
            { version: routing.catalog.version, models: [model] },
            [grant],
            routing.harnesses,
          ),
        ),
    );
  const ordered = Array.sortWith(models, score, Order.flip(Order.Number));
  // With no usage forecast only an included subscription or a zero-rate card has a known bound.
  const withinBudget = (candidate: CatalogModel) =>
    routing.prefer.ceilingUsd === undefined ||
    subscription(candidate) ||
    Option.exists(priceOf(candidate, at), (card) => {
      const zero = (
        rates: Pick<typeof card, "inputPerMTok" | "cachedInputPerMTok" | "outputPerMTok">,
      ) => rates.inputPerMTok === 0 && rates.cachedInputPerMTok === 0 && rates.outputPerMTok === 0;
      return (
        zero(card) &&
        card.cacheWritePerMTok === 0 &&
        (card.longContext === undefined || zero(card.longContext))
      );
    });
  const suitable = Array.filter(
    ordered,
    (model) => Array.contains(model.reasoning, reasoning) && withinBudget(model),
  );
  const confident = Array.filter(suitable, (model) => only || score(model) >= judge.minProbability);
  const viable = Array.isReadonlyArrayNonEmpty(confident) ? confident : suitable;
  const candidates = routing.prefer.subscriptionsFirst
    ? Array.sortWith(viable, subscription, Order.flip(Order.Boolean))
    : viable;
  const choice = Option.getOrUndefined(Array.head(candidates));
  const model = choice ?? Option.getOrUndefined(Array.head(ordered));
  if (model === undefined) return undefined;
  const supportedReasoning = Array.contains(model.reasoning, reasoning)
    ? reasoning
    : Option.getOrUndefined(Array.head(model.reasoning));
  if (supportedReasoning === undefined) return undefined;
  const confidence = only || (Option.isSome(rated) && score(model) >= judge.minProbability);
  const reasonConfident = Option.exists(
    reasonRated,
    (item) => isReasoning(item.label) && Option.isSome(probabilityOf(item, judge)),
  );
  const applied = choice !== undefined && confidence && reasonConfident && judge.automaticRouting;
  const alternative = Option.getOrUndefined(
    Array.findFirst(candidates, (item) => item.name !== model.name),
  );
  const price = priceOf(model, at);
  const originallyRated = Array.findFirst(models, (candidate) => candidate.name === label);
  const budgetFallback =
    label !== model.name && Option.exists(originallyRated, (candidate) => !withinBudget(candidate));
  const uncertainties = Array.getSomes([
    Option.isNone(price) ? Option.some(`no price for ${model.name}`) : Option.none(),
    !judge.automaticRouting
      ? Option.some("automatic routing has not been validated")
      : Option.none(),
    !withinBudget(model)
      ? Option.some("cost cannot be bounded against the spending ceiling without a usage forecast")
      : Option.none(),
    routing.prefer.faster
      ? Option.some("no timing evidence to evaluate faster completion")
      : Option.none(),
    !Array.contains(model.reasoning, reasoning)
      ? Option.some("the model does not support the requested reasoning")
      : Option.none(),
    !confidence || !reasonConfident
      ? Option.some("routing confidence below threshold")
      : Option.none(),
  ]);
  return {
    model: model.name,
    modelId: model.id,
    reasoning: supportedReasoning,
    applied,
    source: "judge",
    policy: policyOf(routing.prefer),
    evidence: Array.appendAll(
      evidence,
      Array.getSomes([
        Option.some(`model choice ${label}; candidate ${model.name} (${score(model)})`),
        budgetFallback
          ? Option.some(`cost for ${label} cannot be bounded against the spending ceiling`)
          : Option.none(),
        Option.map(
          price,
          (p) => `price $${p.inputPerMTok}/$${p.outputPerMTok} per MTok (${p.effective})`,
        ),
      ]),
    ),
    uncertainties,
    alternative: alternative === undefined ? null : { model: alternative.name, reasoning },
  };
};

/** Re-evaluate the paired routing answers against the current catalog, access and policy. */
export const taskRecommendation = (
  task: Pick<ManifestTask, "files" | "model" | "reasoning">,
  judgments: ReadonlyArray<Judgment>,
  config: Pick<Config, "routing" | "judge">,
  at: DateTime.Utc,
) => {
  const answer = (question: "model" | "reasoning"): Answer =>
    Option.match(
      Array.findFirst(judgments, (j) => j.question === question),
      {
        onNone: () => ({ description: "question was not asked", unanswered: "Missing" as const }),
        onSome: (j) => j.answer,
      },
    );
  return recommend(
    task,
    { model: answer("model"), reasoning: answer("reasoning") },
    config,
    at,
    Array.prepend(
      Array.filterMap(judgments, (j) =>
        j.question === "risk" || j.question === "complexity"
          ? Result.succeed(j.message)
          : Result.failVoid,
      ),
      `${Array.length(task.files)} files`,
    ),
  );
};
