import { Effect, Schema } from "effect";

import { Reasoning } from "./reasoning.ts";
import { PrdSectionId, Slug, SpecSectionId, TaskId } from "./ids.ts";

/** A SHA-256 digest: 64 lowercase hex characters. */
export const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).pipe(
  Schema.brand("Sha256Hex"),
);
export type Sha256Hex = typeof Sha256Hex.Type;

/**
 * What a `RateAnswer`'s numbers mean. TypeSafe's are calibrated `"probability"` values; OpenAI's
 * choice scores are `"score"`s, which are never read as probabilities of success. A judgment
 * written before the field existed has none, and was TypeSafe's, so it reads as `"probability"`.
 */
export const ScoreKind = Schema.Literals(["probability", "score"]);
export type ScoreKind = typeof ScoreKind.Type;

export const RateAnswer = Schema.Struct({
  confidence: Schema.optionalKey(Schema.Finite),
  label: Schema.String,
  probabilities: Schema.Record(Schema.String, Schema.Finite),
  scoreKind: Schema.optionalKey(ScoreKind),
});
export type RateAnswer = typeof RateAnswer.Type;

export const ProbabilityAnswer = Schema.Struct({ probability: Schema.Finite });
export type ProbabilityAnswer = typeof ProbabilityAnswer.Type;

/**
 * A rubric score on a scale from `min` to `max`, as OpenAI's `score` question gives it. When the
 * rubric's levels have labels, `label` is the level the model gave the most probability to and
 * `probabilities` holds its distribution over the levels, so a question that acts on a level, such
 * as `size`, can still read it. The numbers are OpenAI's scores, never probabilities of success.
 */
export const ScoreAnswer = Schema.Struct({
  confidence: Schema.optionalKey(Schema.Finite),
  label: Schema.optionalKey(Schema.String),
  max: Schema.Finite,
  min: Schema.Finite,
  probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
  score: Schema.Finite,
});
export type ScoreAnswer = typeof ScoreAnswer.Type;

export const Unanswered = Schema.Struct({
  description: Schema.String,
  unanswered: Schema.Literals(["Refused", "Missing", "Invalid"]),
});
export type Unanswered = typeof Unanswered.Type;

/**
 * The answer to one side question (`spec.judging.side-questions.recording`), recorded on the
 * `faithful` or `inScope` judgment it was asked beside. `wording` is the question as it was
 * asked and `wordingHash` its SHA-256, which identifies it from then on. It has no verdict.
 */
export const SideAnswer = Schema.Struct({
  answer: Schema.Union([ProbabilityAnswer, Unanswered]),
  id: Slug,
  wording: Schema.String,
  wordingHash: Sha256Hex,
});
export type SideAnswer = typeof SideAnswer.Type;

export const JudgmentTarget = Schema.Union([
  Schema.Struct({ id: SpecSectionId, kind: Schema.Literal("section") }),
  Schema.Struct({ id: TaskId, kind: Schema.Literal("task") }),
  Schema.Struct({ kind: Schema.Literal("draft"), title: Schema.String }),
  Schema.Struct({ id: PrdSectionId, kind: Schema.Literal("prd") }),
  Schema.Struct({ kind: Schema.Literal("stack") }),
  Schema.Struct({ kind: Schema.Literal("file"), path: Schema.String }),
]).pipe(Schema.toTaggedUnion("kind"));
export type JudgmentTarget = typeof JudgmentTarget.Type;

/**
 * Every question a judgment can answer. `complete` is no longer asked: it stays so a
 * `judgments.json` written before `built` replaced it still decodes.
 */
export const JudgmentQuestion = Schema.Literals([
  "size",
  "faithful",
  "inScope",
  "buildable",
  "matches",
  "category",
  "model",
  "reasoning",
  "built",
  "complete",
  "ordered",
  "oneFeature",
  "separable",
  "risk",
  "complexity",
  "history",
]);
export type JudgmentQuestion = typeof JudgmentQuestion.Type;

export const Verdict = Schema.Literals(["pass", "flag", "unsure"]);
export type Verdict = typeof Verdict.Type;

const ModelChoice = Schema.Struct({ model: Schema.String, reasoning: Reasoning });
export const Recommendation = Schema.Struct({
  model: Schema.String,
  modelId: Schema.String,
  reasoning: Reasoning,
  source: Schema.Literals(["judge", "history", "planner"]),
  applied: Schema.Boolean,
  evidence: Schema.Array(Schema.String),
  policy: Schema.String,
  uncertainties: Schema.Array(Schema.String),
  alternative: Schema.NullOr(ModelChoice),
});
export type Recommendation = typeof Recommendation.Type;
export const Judgment = Schema.Struct({
  history: Schema.optionalKey(
    Schema.Struct({
      candidates: Schema.Array(
        Schema.Struct({
          model: Schema.String,
          reasoning: Reasoning,
          harness: Schema.String,
          tasks: Schema.Int,
          costPerVerified: Schema.NullOr(Schema.Finite),
          firstPass: Schema.Finite,
          leftOut: Schema.Int,
        }),
      ),
      constraints: Schema.Array(Schema.String),
      selectedHarness: Schema.optionalKey(Schema.String),
      explored: Schema.Boolean,
    }),
  ),
  explanation: Schema.optionalKey(Schema.String),
  recommendation: Schema.optionalKey(Recommendation),
  action: Schema.Literals(["none", "split", "routed"]),
  // `ScoreAnswer` goes before `RateAnswer`: a score that names its levels has a rating's fields too.
  answer: Schema.Union([ScoreAnswer, RateAnswer, ProbabilityAnswer, Unanswered]),
  at: Schema.DateTimeUtcFromString,
  inputHash: Sha256Hex,
  message: Schema.String,
  /** The pinned model that answered this judgment. */
  model: Schema.optionalKey(Schema.String),
  /** The service that answered this judgment: `typesafe` or `openai`. */
  provider: Schema.optionalKey(Schema.String),
  question: JudgmentQuestion,
  round: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  /** The side questions asked beside this question; none unless `judge.sideQuestions` was on. */
  side: Schema.Array(SideAnswer).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  target: JudgmentTarget,
  verdict: Verdict,
});
export type Judgment = typeof Judgment.Type;

/**
 * `.cairn/judgments.json` (`spec.contract.judgments`): the decision model that answered, and
 * every judgment it gave, one per target and question and round.
 */
export const Judgments = Schema.Struct({
  provider: Schema.optionalKey(Schema.String),
  policy: Schema.optionalKey(Schema.String),
  catalogVersion: Schema.optionalKey(Schema.String),
  judgments: Schema.Array(Judgment),
  model: Schema.String,
  version: Schema.Literal(1),
});
export type Judgments = typeof Judgments.Type;

export const JudgmentsJson = Schema.fromJsonString(Judgments);
