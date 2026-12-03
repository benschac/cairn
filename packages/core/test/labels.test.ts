import { SpecSectionId, TaskId } from "@prddd/contract";
import type { Judgment, Label } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Option, Result, Schema, String } from "effect";

import { allowedAnswersOf, effectiveLabelsOf, labelAnswerOf, labelHintOf } from "../src/labels.ts";

const EXAMPLES = [{ id: "a" }, { id: "b" }] as const;

/** A `faithful` label on example `example`, from a person or from an outcome. */
const labelOf = (
  example: string,
  value: "yes" | "no",
  actor: "human:Ada" | "human:Grace" | "human:Linus" | "outcome",
): Label => ({
  actor,
  answer: { type: "yesNo", value },
  at: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  example,
  question: "faithful",
  reason: null,
  source: actor === "outcome" ? "outcome" : "person",
  target: { id: Schema.decodeSync(SpecSectionId)("spec.a"), kind: "section" },
});

const Given = Schema.Struct({
  actor: Schema.Literals(["human:Ada", "human:Grace", "human:Linus", "outcome"]),
  example: Schema.Literals(["a", "b"]),
  value: Schema.Literals(["yes", "no"]),
});

const split = (given: ReadonlyArray<typeof Given.Type>) => {
  const labels = Array.map(given, ({ actor, example, value }) => labelOf(example, value, actor));
  return {
    outcome: Array.filter(labels, ({ source }) => source === "outcome"),
    person: Array.filter(labels, ({ source }) => source === "person"),
  };
};

it.prop(
  "effectiveLabelsOf never keeps an outcome label beside a person label for the same example and question",
  [Schema.Array(Given)],
  ([given]) => {
    const { outcome, person } = split(given);
    Array.forEach(effectiveLabelsOf(EXAMPLES, person, outcome), ({ example, labels, question }) => {
      const hasPerson = Array.some(
        person,
        (label) => label.example === example && label.question === question,
      );
      expect(Array.some(labels, ({ source }) => source === "outcome") && hasPerson).toBe(false);
      expect(Array.every(labels, (label) => label.example === example)).toBe(true);
      expect(Array.every(labels, (label) => (hasPerson ? label.source === "person" : true))).toBe(
        true,
      );
    });
  },
);

it.prop(
  "an example is disputed exactly when its person labels hold two different answers",
  [Schema.Array(Given)],
  ([given]) => {
    const { outcome, person } = split(given);
    Array.forEach(effectiveLabelsOf(EXAMPLES, person, outcome), ({ disputed, example }) => {
      const answers = Array.dedupe(
        Array.filterMap(person, (label) =>
          label.example === example && label.answer.type === "yesNo"
            ? Result.succeed(label.answer.value)
            : Result.failVoid,
        ),
      );
      expect(disputed).toBe(Array.length(answers) === 2);
    });
  },
);

it.prop(
  "every person label is kept, and a question nobody labelled has no entry",
  [Schema.Array(Given)],
  ([given]) => {
    const { outcome, person } = split(given);
    const kept = Array.flatMap(
      effectiveLabelsOf(EXAMPLES, person, outcome),
      ({ labels }) => labels,
    );
    Array.forEach(person, (label) => expect(kept).toContainEqual(label));
    expect(Array.length(effectiveLabelsOf(EXAMPLES, [], []))).toBe(0);
    expect(Array.length(effectiveLabelsOf(EXAMPLES, person, outcome))).toBe(
      Array.length(
        Array.dedupe(Array.map(Array.appendAll(person, outcome), ({ example }) => example)),
      ),
    );
  },
);

it("two people who disagree keep both labels and dispute the example until one changes", () => {
  const ada = labelOf("a", "yes", "human:Ada");
  const grace = labelOf("a", "no", "human:Grace");
  const [disputed] = effectiveLabelsOf(EXAMPLES, [ada, grace], []);
  expect(disputed?.labels).toEqual([ada, grace]);
  expect(disputed?.disputed).toBe(true);
  // Grace labels the example again, as Ada did: the store holds one label per person.
  const [agreed] = effectiveLabelsOf(EXAMPLES, [ada, labelOf("a", "yes", "human:Grace")], []);
  expect(agreed?.disputed).toBe(false);
  expect(agreed?.labels).toHaveLength(2);
});

it("a person's label leaves only the person's when the example has an outcome label", () => {
  const outcome = labelOf("a", "no", "outcome");
  const ada = labelOf("a", "yes", "human:Ada");
  expect(effectiveLabelsOf(EXAMPLES, [], [outcome])[0]?.labels).toEqual([outcome]);
  expect(effectiveLabelsOf(EXAMPLES, [ada], [outcome])).toEqual([
    { disputed: false, example: "a", labels: [ada], question: "faithful" },
  ]);
  // An outcome label on another example is not dropped.
  expect(
    Array.map(
      effectiveLabelsOf(EXAMPLES, [ada], [labelOf("b", "no", "outcome")]),
      ({ example }) => example,
    ),
  ).toEqual(["a", "b"]);
});

it("a label on an example that was not stored is left out", () => {
  expect(effectiveLabelsOf(EXAMPLES, [labelOf("z", "yes", "human:Ada")], [])).toEqual([]);
});

it("a rate question allows its levels and a classify question its options", () => {
  expect(
    allowedAnswersOf([
      { description: "a", label: "too_small" },
      { description: "b", label: "right" },
    ]),
  ).toEqual(["too_small", "right"]);
  expect(allowedAnswersOf({ opus: "hard work", sonnet: "usual work" })).toEqual(["opus", "sonnet"]);
  expect(allowedAnswersOf(null)).toEqual([]);
});

it("a yes or no question takes yes or no, and a model takes one of its names", () => {
  expect(labelAnswerOf("yesNo", [], "yes")).toEqual(
    Result.succeed({ type: "yesNo", value: "yes" }),
  );
  expect(Result.isFailure(labelAnswerOf("yesNo", [], "right"))).toBe(true);
  const models = ["opus", "sonnet"];
  expect(labelAnswerOf("option", models, "sonnet")).toEqual(
    Result.succeed({ type: "option", value: "sonnet" }),
  );
  expect(labelAnswerOf("level", ["too_small", "right"], "right")).toEqual(
    Result.succeed({ type: "level", value: "right" }),
  );
  const refused = labelAnswerOf("option", models, "yes");
  expect(Result.isFailure(refused) ? refused.failure : "").toContain("opus, sonnet");
  expect(Option.isNone(Result.getSuccess(labelAnswerOf("level", models, "big")))).toBe(true);
});

const judgedAs = (
  verdict: "pass" | "flag" | "unsure",
  target: Judgment["target"],
  question: Judgment["question"],
  answer: Judgment["answer"],
): Pick<Judgment, "answer" | "question" | "target" | "verdict"> => ({
  answer,
  question,
  target,
  verdict,
});

it("a flag or unsure judgment gets one complete prd label command per answer, and a pass none", () => {
  const task: Judgment["target"] = { id: Schema.decodeSync(TaskId)("t12"), kind: "task" };
  const size = {
    label: "too_large",
    probabilities: { too_small: 0.1, right: 0.2, too_large: 0.7 },
  };
  expect(labelHintOf(judgedAs("flag", task, "size", size))).toEqual([
    "prd label t12 size too_small",
    "prd label t12 size right",
    "prd label t12 size too_large",
  ]);
  expect(labelHintOf(judgedAs("unsure", task, "faithful", { probability: 0.5 }))).toEqual([
    "prd label t12 faithful yes",
    "prd label t12 faithful no",
  ]);
  expect(labelHintOf(judgedAs("pass", task, "size", size))).toEqual([]);
  expect(
    labelHintOf(judgedAs("flag", { kind: "draft", title: "x" }, "faithful", { probability: 0.1 })),
  ).toEqual([]);
  expect(Array.some(labelHintOf(judgedAs("flag", task, "size", size)), String.includes("|"))).toBe(
    false,
  );
});
