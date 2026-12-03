import type { Judgment, JudgmentTarget, Label, SideAnswer, Verdict } from "@prddd/contract";
import { LabelQuestion, ProbabilityAnswer, RateAnswer, Slug } from "@prddd/contract";
import { Array, Match, Number, Option, Order, Record, Result, Schema, Struct } from "effect";

import type { EffectiveLabels } from "./labels.ts";
import { yesNoOf, type Thresholds } from "./judging/verdicts.ts";

/** A question shows its rates from this many effective labels on, and only its count before. */
export const MIN_LABELS = 30;

/** A stored `judge_examples` row, as far as the scores need it. */
export interface StatsExample {
  /** The answer the judge gave this example's own question. */
  readonly answer: Judgment["answer"];
  readonly id: string;
  readonly question: LabelQuestion;
  /** The side answers recorded beside the question; none unless side questions were on. */
  readonly side: ReadonlyArray<SideAnswer>;
  readonly target: JudgmentTarget;
  readonly verdict: Verdict;
}

/** What `judgeStatsOf` reads besides the examples and their labels. */
export interface StatsContext {
  /**
   * The side questions declared now, each as its ID and wording hash joined by a space; any other
   * wording recorded is an earlier wording.
   */
  readonly current: ReadonlyArray<string>;
  /** `judge.pass` and `judge.flag`, which read a side answer as yes or no. */
  readonly thresholds: Pick<Thresholds, "flag" | "pass">;
}

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** How many examples of one labelled answer the judge gave each verdict. */
const Split = Schema.Struct({
  answer: Schema.String,
  flag: Count,
  pass: Count,
  unsure: Count,
});

const Rates = Schema.Struct({
  /** Examples whose verdict agreed with the label. */
  agreed: Count,
  /** `agreed` over `scored`; none when nothing was scored. */
  agreement: Schema.NullOr(Schema.Finite),
  /** Agreed and disagreed examples. */
  scored: Count,
  split: Schema.Array(Split),
  /** `enough` labels whose judge chose something other than what ran. */
  unscored: Count,
});

const Answers = Schema.Struct({ no: Count, yes: Count });

/** One side question's wording: the labelled answers split by what it answered. */
const SideStats = Schema.Struct({
  /** Its wording is no longer declared. */
  earlier: Schema.Boolean,
  id: Slug,
  whenNo: Answers,
  whenYes: Answers,
  wording: Schema.String,
  wordingHash: Schema.String,
});

const QuestionStats = Schema.Struct({
  disputed: Count,
  /** Effective labels, disputed examples included. */
  labels: Count,
  outcome: Count,
  person: Count,
  question: LabelQuestion,
  /** None below `MIN_LABELS` labels. */
  rates: Schema.NullOr(Rates),
  side: Schema.Array(SideStats),
  target: Schema.Literals(["section", "task", "draft", "prd", "stack", "file"]),
});

/** What `prd stats --judge --json` prints: one entry per label question. */
export const JudgeStats = Schema.Struct({ questions: Schema.Array(QuestionStats) });
export type JudgeStats = typeof JudgeStats.Type;

type Score = "agreed" | "disagreed" | "skipped" | "unscored";

interface Settled {
  readonly example: StatsExample;
  readonly label: Label;
}

const isRate = Schema.is(RateAnswer);
const isProbability = Schema.is(ProbabilityAnswer);

/** The label the judge's answer names; none when it gave no rating. */
const judgedLabelOf = (answer: Judgment["answer"]) =>
  isRate(answer) ? Option.some(answer.label) : Option.none<string>();

const scoreWhen = (agrees: boolean): Score => (agrees ? "agreed" : "disagreed");

/**
 * Whether the judge's verdict agrees with one label (`spec.judging.labels.judge-stats`). An
 * `unsure` verdict, or a flag or pass the judge gave no rating for where a rating decides, scores
 * nothing. An `enough` label scores only when the judge chose what ran.
 */
const scoreOf = ({ example, label }: Settled): Score => {
  if (example.verdict === "unsure") return "skipped";
  const judged = judgedLabelOf(example.answer);
  const equals = (value: string): Score =>
    Option.match(judged, {
      onNone: () => "skipped",
      onSome: (chose) => scoreWhen(chose === value),
    });
  return Match.value(label.answer).pipe(
    Match.discriminatorsExhaustive("type")({
      enough: ({ ran, value }) =>
        Option.match(judged, {
          onNone: (): Score => "skipped",
          onSome: (chose): Score => (chose === ran ? scoreWhen(value === "enough") : "unscored"),
        }),
      level: ({ value }) =>
        label.question === "size" && example.verdict === "pass"
          ? scoreWhen(value === "right")
          : equals(value),
      option: ({ value }) => equals(value),
      yesNo: ({ value }) => scoreWhen(value === (example.verdict === "pass" ? "yes" : "no")),
    }),
  );
};

/**
 * The label that settles `example`. Outcome labels can hold several `enough` answers for one
 * example, one for each model or level that failed before an escalation; the one for what the judge
 * chose is the one that scores it, and the first stands otherwise.
 */
const labelOf = (example: StatsExample, labels: Array.NonEmptyReadonlyArray<Label>): Label => {
  const judged = judgedLabelOf(example.answer);
  return Option.getOrElse(
    Array.findFirst(labels, ({ answer }) =>
      Option.exists(judged, (chose) => answer.type === "enough" && answer.ran === chose),
    ),
    () => Array.headNonEmpty(labels),
  );
};

const count = <A>(items: ReadonlyArray<A>, when: (item: A) => boolean) =>
  Array.length(Array.filter(items, when));

const splitOf = (settled: ReadonlyArray<Settled>) =>
  Array.map(
    Array.sortWith(
      Record.toEntries(Array.groupBy(settled, ({ label }): string => label.answer.value)),
      Struct.get(0),
      Order.String,
    ),
    ([answer, items]) => ({
      answer,
      flag: count(items, ({ example }) => example.verdict === "flag"),
      pass: count(items, ({ example }) => example.verdict === "pass"),
      unsure: count(items, ({ example }) => example.verdict === "unsure"),
    }),
  );

const ratesOf = (settled: ReadonlyArray<Settled>) => {
  const scores = Array.map(settled, scoreOf);
  const agreed = count(scores, (score) => score === "agreed");
  const scored = agreed + count(scores, (score) => score === "disagreed");
  return {
    agreed,
    agreement: scored === 0 ? null : agreed / scored,
    scored,
    split: splitOf(settled),
    unscored: count(scores, (score) => score === "unscored"),
  };
};

const byWording = Order.combine(
  Order.mapInput(Order.String, (side: typeof SideStats.Type) => side.id),
  Order.combine(
    Order.mapInput(Order.Boolean, (side: typeof SideStats.Type) => side.earlier),
    Order.mapInput(Order.String, (side: typeof SideStats.Type) => side.wordingHash),
  ),
);

/**
 * For each side question wording recorded on the labelled examples, how the labelled answers split
 * among the examples where it read yes and where it read no (`yesNoOf`; an `unsure` side answer
 * is left out; so is a disputed example, though its wordings are still listed). Wordings are
 * grouped by hash, so an earlier wording is counted apart.
 */
const sideOf = (
  labelled: ReadonlyArray<Settled & { readonly disputed: boolean }>,
  context: StatsContext,
) => {
  const read = Array.flatMap(labelled, ({ disputed, example, label }) =>
    Array.map(example.side, (side) => ({
      disputed,
      label,
      read: isProbability(side.answer)
        ? yesNoOf(Result.succeed({ probability: side.answer.probability }), context.thresholds)
        : "unsure",
      side,
    })),
  );
  const tally = (
    items: ReadonlyArray<(typeof read)[number]>,
    reading: "yes" | "no",
  ): typeof Answers.Type => {
    const mine = Array.filter(items, (item) => item.read === reading && !item.disputed);
    const given = (value: string) =>
      count(mine, ({ label }) => label.answer.type === "yesNo" && label.answer.value === value);
    return { no: given("no"), yes: given("yes") };
  };
  return Array.sort(
    Array.map(
      Record.values(Array.groupBy(read, ({ side }): string => `${side.id} ${side.wordingHash}`)),
      (items) => ({
        earlier: !Array.contains(
          context.current,
          `${Array.headNonEmpty(items).side.id} ${Array.headNonEmpty(items).side.wordingHash}`,
        ),
        id: Array.headNonEmpty(items).side.id,
        whenNo: tally(items, "no"),
        whenYes: tally(items, "yes"),
        wording: Array.headNonEmpty(items).side.wording,
        wordingHash: Array.headNonEmpty(items).side.wordingHash,
      }),
    ),
    byWording,
  );
};

/**
 * What the labels say about the judge (`spec.judging.labels.judge-stats`), one entry per target
 * kind and question that has labels. Pure.
 *
 * - **Counts.** Effective labels, by source; a disputed example is counted, and counted apart.
 * - **Rates**, once a question has `MIN_LABELS` effective labels: over the undisputed examples
 *   whose verdict is `pass` or `flag`, the share the label agrees with, and for each labelled
 *   answer how many examples got `pass`, `flag` or `unsure`. A disputed example adds to neither.
 * - **Side questions** of a question that has labels, grouped by wording hash.
 *
 * A label whose example is not in `examples` is dropped.
 */
export const judgeStatsOf = (
  examples: ReadonlyArray<StatsExample>,
  effective: ReadonlyArray<EffectiveLabels>,
  context: StatsContext,
): JudgeStats => {
  const byId = Record.fromIterableBy(examples, ({ id }) => id);
  const labelled = Array.filterMap(effective, (entry) =>
    Option.match(Record.get(byId, entry.example), {
      onNone: () => Result.failVoid,
      onSome: (example) =>
        Result.succeed({
          disputed: entry.disputed,
          example,
          label: labelOf(example, entry.labels),
        }),
    }),
  );
  return {
    questions: Array.map(
      Array.sortWith(
        Record.toEntries(
          Array.groupBy(
            labelled,
            ({ example }): string => `${example.target.kind} ${example.question}`,
          ),
        ),
        Struct.get(0),
        Order.String,
      ),
      ([, items]) => {
        const first = Array.headNonEmpty(items).example;
        const settled = Array.filter(items, ({ disputed }) => !disputed);
        const total = Array.length(items);
        const person = count(items, ({ label }) => label.source === "person");
        return {
          disputed: total - Array.length(settled),
          labels: total,
          outcome: total - person,
          person,
          question: first.question,
          rates: Number.isGreaterThanOrEqualTo(total, MIN_LABELS) ? ratesOf(settled) : null,
          side: sideOf(items, context),
          target: first.target.kind,
        };
      },
    ),
  };
};
