import { Slug } from "@prddd/contract";
import { Array, Result, Schema } from "effect";

/**
 * A narrower yes or no question asked about the same input, in the same request, as a section's
 * `faithful` or `inScope` question (`spec.judging.side-questions.declaring`). `wording` is the
 * probability's description, asked as written.
 */
export const SideQuestion = Schema.Struct({
  id: Slug,
  wording: Schema.String.check(Schema.isMinLength(1)),
});
export type SideQuestion = typeof SideQuestion.Type;

/** The most side questions one main question has. */
export const MAX_SIDE_QUESTIONS = 5;

/** Two side questions of one list share a decision name, so only one would be asked. */
const distinctIds = Schema.makeFilter<ReadonlyArray<SideQuestion>>((list) =>
  Array.length(Array.dedupeWith(list, (a, b) => a.id === b.id)) === Array.length(list)
    ? undefined
    : "side question IDs must be distinct within a list",
);

const SideList = Schema.Array(SideQuestion).check(
  Schema.isMaxLength(MAX_SIDE_QUESTIONS),
  distinctIds,
);

/** The side questions of the two section questions that have them. */
export const SideQuestions = Schema.Struct({ faithful: SideList, inScope: SideList });
export type SideQuestions = typeof SideQuestions.Type;

/** The main question a side question belongs to. */
export type SideParent = keyof SideQuestions;

/**
 * Side questions from `input`. A list of more than `MAX_SIDE_QUESTIONS` for one question, and any
 * key other than `faithful` or `inScope`, fail.
 */
export const sideQuestionsFrom = (input: unknown) =>
  Schema.decodeUnknownResult(SideQuestions)(input, { onExcessProperty: "error" });

/**
 * The side questions asked now, written by hand. They are decoded when the module loads, so a list
 * that breaks either rule fails `pnpm check`.
 */
export const SIDE_QUESTIONS: SideQuestions = Result.getOrThrow(
  sideQuestionsFrom({
    faithful: [
      {
        id: "named",
        wording:
          "Every behaviour its PRD sections name has a sentence in the section that builds it.",
      },
      {
        id: "statements",
        wording:
          "Every done-when statement of its PRD sections has a test in the section that proves it.",
      },
      {
        id: "edges",
        wording:
          "The section says what happens in each failure or empty case its PRD sections mention.",
      },
    ],
    inScope: [
      {
        id: "no-extra-command",
        wording: "The section adds no command, flag or setting that its PRD sections do not name.",
      },
      {
        id: "no-extra-store",
        wording: "The section adds no stored field or file that its PRD sections do not need.",
      },
    ],
  }),
);
