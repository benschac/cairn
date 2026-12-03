import type { Judgment, Label, LabelAnswer, LabelAnswerType, LabelQuestion } from "@prddd/contract";
import { LabelAnswer as LabelAnswerSchema, labelQuestionOf } from "@prddd/contract";
import { Array, Match, Option, Predicate, Record, Result, Schema } from "effect";

/** The labels that settle one question of one example, and whether the people who gave them disagree. */
export interface EffectiveLabels {
  readonly disputed: boolean;
  /** The `judge_examples` row the labels answer. */
  readonly example: string;
  readonly labels: Array.NonEmptyReadonlyArray<Label>;
  readonly question: LabelQuestion;
}

const sameAnswer = Schema.toEquivalence(LabelAnswerSchema);

/**
 * The labels that count, per example and question (`spec.judging.labels.prd-label`). Every person
 * label is kept. A person label drops the outcome labels for the same example and question. When
 * person labels hold two different answers the example is `disputed`, and a score leaves it out
 * until one person changes theirs. A label on an example not in `examples` is dropped, and a
 * question nobody labelled has no entry.
 */
export const effectiveLabelsOf = (
  examples: ReadonlyArray<{ readonly id: string }>,
  personLabels: ReadonlyArray<Label>,
  outcomeLabels: ReadonlyArray<Label>,
): ReadonlyArray<EffectiveLabels> =>
  Array.flatMap(examples, ({ id }) => {
    const people = Array.filter(personLabels, ({ example }) => example === id);
    const outcomes = Array.filter(outcomeLabels, ({ example }) => example === id);
    return Array.filterMap(
      Array.dedupe(Array.map(Array.appendAll(people, outcomes), ({ question }) => question)),
      (question) => {
        const given = Array.filter(people, (label) => label.question === question);
        const labels = Array.isReadonlyArrayNonEmpty(given)
          ? given
          : Array.filter(outcomes, (label) => label.question === question);
        return Array.isReadonlyArrayNonEmpty(labels)
          ? Result.succeed({
              disputed:
                Array.length(
                  Array.dedupeWith(
                    Array.map(given, ({ answer }) => answer),
                    sameAnswer,
                  ),
                ) > 1,
              example: id,
              labels,
              question,
            })
          : Result.failVoid;
      },
    );
  });

/**
 * The answers a stored question's criteria allow: the labels of a rate question's levels, or the
 * names of a classify question's options; none for any other criteria.
 */
export const allowedAnswersOf = (criteria: unknown): ReadonlyArray<string> =>
  Match.value(criteria).pipe(
    Match.when(Array.isArray, (levels) =>
      Array.filterMap(levels, (level: unknown) =>
        Predicate.hasProperty(level, "label") && Predicate.isString(level.label)
          ? Result.succeed(level.label)
          : Result.failVoid,
      ),
    ),
    Match.when(Predicate.isObject, (options) => Record.keys(options)),
    Match.orElse(() => []),
  );

/**
 * A person's answer as a label holds it, or why it is refused. A yes or no question takes `yes`
 * or `no`; a level or option question takes one of `allowed`.
 */
export const labelAnswerOf = (
  answerType: LabelAnswerType,
  allowed: ReadonlyArray<string>,
  text: string,
): Result.Result<LabelAnswer, string> =>
  Match.value(answerType).pipe(
    Match.when("yesNo", () =>
      text === "yes" || text === "no"
        ? Result.succeed<LabelAnswer>({ type: "yesNo", value: text })
        : Result.fail(`${text} is not an answer: the answers are yes and no`),
    ),
    Match.orElse((type) =>
      Array.contains(allowed, text)
        ? Result.succeed<LabelAnswer>({ type, value: text })
        : Result.fail(`${text} is not an answer: the answers are ${Array.join(allowed, ", ")}`),
    ),
  );

/**
 * The commands that would settle a `flag` or `unsure` judgment (`spec.judging.labels.review-hints`):
 * one complete `prd label` command per allowed answer, each its own line. A `pass`, a draft or file
 * (no ID to name), a question nobody labels and a judgment with no levels to choose from get none.
 */
export const labelHintOf = ({
  answer,
  question,
  target,
  verdict,
}: Pick<Judgment, "answer" | "question" | "target" | "verdict">): ReadonlyArray<string> => {
  const name = Match.value(target).pipe(
    Match.when({ kind: "task" }, ({ id }) => Option.some<string>(id)),
    Match.when({ kind: "section" }, ({ id }) => Option.some<string>(id)),
    Match.when({ kind: "prd" }, ({ id }) => Option.some<string>(id)),
    Match.when({ kind: "stack" }, () => Option.some("stack")),
    Match.orElse(() => Option.none<string>()),
  );
  if (verdict === "pass") {
    return [];
  }
  return Option.match(Option.all([name, labelQuestionOf(target, question)]), {
    onNone: () => [],
    onSome: ([id, { answerType }]) =>
      Array.map(
        answerType === "yesNo"
          ? ["yes", "no"]
          : "probabilities" in answer
            ? Record.keys(answer.probabilities)
            : [],
        (choice) => `prd label ${id} ${question} ${choice}`,
      ),
  });
};
