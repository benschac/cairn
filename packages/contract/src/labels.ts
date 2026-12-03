import { Option, Record, Schema } from "effect";

import {
  JudgmentQuestion,
  JudgmentTarget,
  ProbabilityAnswer,
  Sha256Hex,
  Unanswered,
  Verdict,
} from "./judgments.ts";

/** The question a label answers: named as its judgment question is named. */
export const LabelQuestion = JudgmentQuestion;
export type LabelQuestion = typeof LabelQuestion.Type;

const yesNoQuestions = Schema.Literals([
  "faithful",
  "inScope",
  "buildable",
  "matches",
  "ordered",
  "built",
  "oneFeature",
]);
const levelQuestions = Schema.Literals(["size", "reasoning", "risk", "complexity"]);
const optionQuestions = Schema.Literals(["model", "category"]);
const enoughQuestions = Schema.Literals(["model", "reasoning"]);

/** The kind of answer a label question takes. */
export const LabelAnswerType = Schema.Literals(["yesNo", "level", "option"]);
export type LabelAnswerType = typeof LabelAnswerType.Type;

const answerTypes = {
  ...Record.fromIterableWith(yesNoQuestions.literals, (q) => [q, "yesNo"] as const),
  ...Record.fromIterableWith(levelQuestions.literals, (q) => [q, "level"] as const),
  ...Record.fromIterableWith(optionQuestions.literals, (q) => [q, "option"] as const),
} as const;

/**
 * The label question for a judgment question on a target, with the type its answer must have;
 * none when that question is not labelled. `size` is labelled for a section and for a task.
 */
export const labelQuestionOf = (
  target: JudgmentTarget,
  question: LabelQuestion,
): Option.Option<{ readonly question: LabelQuestion; readonly answerType: LabelAnswerType }> =>
  question === "size" && target.kind !== "section" && target.kind !== "task"
    ? Option.none()
    : Option.map(Record.get(answerTypes, question), (answerType) => ({ question, answerType }));

const YesNoAnswer = Schema.Struct({
  type: Schema.Literal("yesNo"),
  value: Schema.Literals(["yes", "no"]),
});
/** A rate question's level: `too_small`, `right`, `too_large`, or a reasoning level. */
const LevelAnswer = Schema.Struct({ type: Schema.Literal("level"), value: Schema.String });
/** A classify question's option: a model or a category name. */
const OptionAnswer = Schema.Struct({ type: Schema.Literal("option"), value: Schema.String });
/** Outcome labels on `model` and `reasoning` only. */
const EnoughAnswer = Schema.Struct({
  type: Schema.Literal("enough"),
  ran: Schema.String,
  value: Schema.Literals(["enough", "not enough"]),
});

export const LabelAnswer = Schema.Union([YesNoAnswer, LevelAnswer, OptionAnswer, EnoughAnswer]);
export type LabelAnswer = typeof LabelAnswer.Type;

const common = {
  /** The `judge_examples` row it answers. */
  example: Schema.String,
  target: JudgmentTarget,
  source: Schema.Literals(["person", "outcome"]),
  actor: Schema.Union([
    Schema.Literal("outcome"),
    Schema.TemplateLiteral(["human:", Schema.String]),
  ]),
  at: Schema.DateTimeUtcFromString,
  /** An outcome label's rule, such as "verified on its first attempt". */
  reason: Schema.NullOr(Schema.String),
};

/**
 * A label. Its answer has the type of its question: a yes or no question holds `yesNo`, a rate
 * question a `level`, a classify question an `option`. Any other pairing fails to decode.
 * An `enough` answer is an outcome label on `model` and `reasoning` only.
 */
export const Label = Schema.Union([
  Schema.Struct({
    ...common,
    question: yesNoQuestions,
    answer: YesNoAnswer,
  }),
  // `size` is labelled for a section and for a task only.
  Schema.Struct({
    ...common,
    target: Schema.Union([JudgmentTarget.members[0], JudgmentTarget.members[1]]),
    question: Schema.Literal("size"),
    answer: LevelAnswer,
  }),
  Schema.Struct({
    ...common,
    question: Schema.Literals(["reasoning", "risk", "complexity"]),
    answer: LevelAnswer,
  }),
  Schema.Struct({
    ...common,
    question: optionQuestions,
    answer: OptionAnswer,
  }),
  Schema.Struct({
    ...common,
    source: Schema.Literal("outcome"),
    actor: Schema.Literal("outcome"),
    question: enoughQuestions,
    answer: EnoughAnswer,
  }),
]);
export type Label = typeof Label.Type;

/**
 * The answer to a side question that was asked beside a judged question, with the wording that was
 * asked and the SHA-256 of that wording, so answers to a reworded question are never mixed.
 */
export const SideAnswer = Schema.Struct({
  answer: Schema.Union([ProbabilityAnswer, Unanswered]),
  id: Schema.String,
  wording: Schema.String,
  wordingHash: Sha256Hex,
});
export type SideAnswer = typeof SideAnswer.Type;

/**
 * One line of `prd labels export` (`spec.judging.labels.export`): a judged example with what a tool
 * outside prddd needs to use it: the question's wording and criteria, the input, every answer as
 * given, side answers included, and the effective labels. It is written after redaction.
 */
export const LabelledExample = Schema.Struct({
  version: Schema.Literal(1),
  /** The `judge_examples` row. */
  example: Schema.String,
  target: JudgmentTarget,
  question: Schema.Struct({
    name: LabelQuestion,
    judged: JudgmentQuestion,
    /** The instructions the question was asked with. */
    wording: Schema.String,
    /** The JSON of the levels or options it was asked with; empty for a yes or no question. */
    criteria: Schema.String,
    answerType: LabelAnswerType,
  }),
  provider: Schema.String,
  model: Schema.String,
  /** The encoded input, as stored. */
  input: Schema.Unknown,
  /** Every decision as answered, side answers included. */
  answers: Schema.Unknown,
  side: Schema.Array(SideAnswer),
  verdict: Verdict,
  /** The effective labels: a person's, or else the outcome's. */
  labels: Schema.NonEmptyArray(Label),
  /** Two people gave different answers. */
  disputed: Schema.Boolean,
  at: Schema.DateTimeUtcFromString,
});
export type LabelledExample = typeof LabelledExample.Type;
