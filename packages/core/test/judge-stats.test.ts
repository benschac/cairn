import { expect, it } from "@effect/vitest";
import { Sha256Hex, Slug, SpecSectionId, TaskId } from "@prddd/contract";
import { Label } from "@prddd/contract";
import type { Judgment } from "@prddd/contract";
import { Array, DateTime, Option, Schema, String, Struct } from "effect";

import { judgeStatsOf, MIN_LABELS, type StatsExample } from "../src/judge-stats.ts";
import { effectiveLabelsOf } from "../src/labels.ts";

const thresholds = { flag: 0.3, pass: 0.7 };
const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const section = { id: SpecSectionId.make("spec.a"), kind: "section" } as const;
const task = { id: TaskId.make("t1"), kind: "task" } as const;
const OLD = Sha256Hex.make(String.repeat(64)("a"));
const NEW = Sha256Hex.make(String.repeat(64)("b"));

type Verdict = StatsExample["verdict"];
type Answer = Judgment["answer"];

const rated = (label: string): Answer => ({ label, probabilities: { [label]: 0.9 } });

const exampleOf = (
  id: string,
  fields: Partial<StatsExample> & Pick<StatsExample, "question" | "verdict">,
): StatsExample => ({
  answer: { probability: 0.9 },
  id,
  side: [],
  target: section,
  ...fields,
});

const decodeLabel = Schema.decodeUnknownSync(Label);

const labelOf = (
  example: StatsExample,
  answer: Label["answer"],
  who: { readonly actor: string; readonly reason: string | null; readonly source: string },
): Label =>
  decodeLabel({
    ...who,
    answer,
    at: DateTime.formatIso(at),
    example: example.id,
    question: example.question,
    target: example.target,
  });

const person = (
  example: StatsExample,
  answer: Label["answer"],
  actor: `human:${string}` = "human:Ada",
): Label => labelOf(example, answer, { actor, reason: null, source: "person" });

const outcome = (example: StatsExample, answer: Label["answer"]): Label =>
  labelOf(example, answer, {
    actor: "outcome",
    reason: "verified on its first attempt",
    source: "outcome",
  });

const yes = { type: "yesNo", value: "yes" } as const;
const no = { type: "yesNo", value: "no" } as const;

const statsOf = (
  examples: ReadonlyArray<StatsExample>,
  people: ReadonlyArray<Label>,
  outcomes: ReadonlyArray<Label> = [],
  current: ReadonlyArray<string> = [`named ${NEW}`],
) => judgeStatsOf(examples, effectiveLabelsOf(examples, people, outcomes), { current, thresholds });

/** `n` `faithful` examples judged `verdict` and labelled `label` by one person each. */
const faithful = (n: number, verdict: Verdict, label: typeof yes | typeof no, from = 0) => {
  const examples = Array.makeBy(n, (i) =>
    exampleOf(`f${from + i}`, { question: "faithful", verdict }),
  );
  return { examples, labels: Array.map(examples, (example) => person(example, label)) };
};

const only = (stats: ReturnType<typeof statsOf>) => {
  expect(Array.length(stats.questions)).toBe(1);
  return Option.getOrThrow(Array.head(stats.questions));
};

const Judged = Schema.Struct({
  disputed: Schema.Boolean,
  value: Schema.Literals(["yes", "no"]),
  verdict: Schema.Literals(["pass", "flag", "unsure"]),
});

/** Thirty labelled examples, so the rates show, then the generated ones, some of them disputed. */
const mixed = (given: ReadonlyArray<typeof Judged.Type>) => {
  const base = faithful(MIN_LABELS, "pass", yes);
  const generated = Array.map(given, ({ disputed, value, verdict }, i) => {
    const example = exampleOf(`g${i}`, { question: "faithful", verdict });
    return {
      example,
      labels: disputed
        ? [person(example, yes, "human:Ada"), person(example, no, "human:Grace")]
        : [person(example, { type: "yesNo", value })],
    };
  });
  return {
    examples: Array.appendAll(base.examples, Array.map(generated, Struct.get("example"))),
    labels: Array.appendAll(base.labels, Array.flatMap(generated, Struct.get("labels"))),
  };
};

it.prop("a disputed example adds to no agreement or split", [Schema.Array(Judged)], ([given]) => {
  const undisputed = Array.filter(given, ({ disputed }) => !disputed);
  const all = mixed(given);
  const none = mixed(undisputed);
  const withDisputes = only(statsOf(all.examples, all.labels));
  const without = only(statsOf(none.examples, none.labels));
  expect(withDisputes.rates).toEqual(without.rates);
  expect(withDisputes.disputed).toBe(Array.length(given) - Array.length(undisputed));
  expect(withDisputes.labels).toBe(without.labels + withDisputes.disputed);
});

it.prop(
  "the split counts sum to the undisputed labelled examples",
  [Schema.Array(Judged)],
  ([given]) => {
    const { examples, labels } = mixed(given);
    const entry = only(statsOf(examples, labels));
    const total = Array.reduce(
      entry.rates?.split ?? [],
      0,
      (sum, { flag, pass, unsure }) => sum + flag + pass + unsure,
    );
    expect(total).toBe(entry.labels - entry.disputed);
    expect(entry.person + entry.outcome).toBe(entry.labels);
  },
);

it("counts labels by source, scores agreement and splits verdicts by labelled answer", () => {
  // Size of tasks: 5 outcome labels (right) beside 25 person labels.
  const sized = Array.makeBy(30, (i) =>
    exampleOf(`s${i}`, {
      answer: rated(i < 20 ? "right" : "too_large"),
      question: "size",
      target: task,
      verdict: i < 20 ? "pass" : "flag",
    }),
  );
  const labels = Array.map(
    sized,
    (example, i) =>
      ({
        answer: { type: "level", value: i < 18 || i >= 24 ? "right" : "too_large" },
        example,
      }) as const,
  );
  const outcomes = Array.map(Array.take(labels, 5), ({ answer, example }) =>
    outcome(example, answer),
  );
  const people = Array.map(Array.drop(labels, 5), ({ answer, example }) => person(example, answer));
  const entry = only(statsOf(sized, people, outcomes));
  expect(entry).toMatchObject({
    labels: 30,
    outcome: 5,
    person: 25,
    question: "size",
    target: "task",
  });
  // 18 of the 20 passes agree, 4 of the 10 flags agree.
  expect(entry.rates).toMatchObject({ agreed: 22, scored: 30, unscored: 0 });
  expect(entry.rates?.agreement).toBeCloseTo(22 / 30);
  expect(entry.rates?.split).toEqual([
    { answer: "right", flag: 6, pass: 18, unsure: 0 },
    { answer: "too_large", flag: 4, pass: 2, unsure: 0 },
  ]);
});

it("shows a question's count and no rates at 29 labels, and its rates at the thirtieth", () => {
  const { examples, labels } = faithful(MIN_LABELS, "pass", yes);
  const before = only(statsOf(Array.dropRight(examples, 1), Array.dropRight(labels, 1)));
  expect(before).toMatchObject({ labels: 29, rates: null });
  const after = only(statsOf(examples, labels));
  expect(after.labels).toBe(30);
  expect(after.rates).toMatchObject({ agreed: 30, agreement: 1, scored: 30 });
});

it("agrees a yes with a pass and a no with a flag, and scores no unsure verdict", () => {
  const passYes = faithful(10, "pass", yes);
  const passNo = faithful(4, "pass", no, 10);
  const flagNo = faithful(8, "flag", no, 20);
  const flagYes = faithful(3, "flag", yes, 30);
  const unsure = faithful(5, "unsure", yes, 40);
  const all = [passYes, passNo, flagNo, flagYes, unsure];
  const entry = only(
    statsOf(Array.flatMap(all, Struct.get("examples")), Array.flatMap(all, Struct.get("labels"))),
  );
  expect(entry.rates).toMatchObject({ agreed: 18, scored: 25 });
  expect(entry.rates?.split).toEqual([
    { answer: "no", flag: 8, pass: 4, unsure: 0 },
    { answer: "yes", flag: 3, pass: 10, unsure: 5 },
  ]);
});

it("agrees a model or category label when the judge's label is the labelled value", () => {
  const examples = Array.makeBy(MIN_LABELS, (i) =>
    exampleOf(`m${i}`, {
      answer: rated("opus"),
      question: "model",
      target: task,
      verdict: i % 2 === 0 ? "pass" : "flag",
    }),
  );
  const people = Array.map(examples, (example, i) =>
    person(example, { type: "option", value: i < 24 ? "opus" : "sonnet" }),
  );
  const entry = only(statsOf(examples, people));
  expect(entry.rates).toMatchObject({ agreed: 24, scored: 30 });
});

it("scores an enough label only when the judge chose what ran", () => {
  const examples = Array.makeBy(MIN_LABELS, (i) =>
    exampleOf(`e${i}`, {
      answer: rated(i < 20 ? "sonnet" : "opus"),
      question: "model",
      target: task,
      verdict: "pass",
    }),
  );
  // Every task verified on sonnet. A judge that chose opus for it settles nothing.
  const outcomes = Array.map(examples, (example, i) =>
    outcome(example, {
      ran: "sonnet",
      type: "enough",
      value: i < 17 || i >= 20 ? "enough" : "not enough",
    }),
  );
  const entry = only(statsOf(examples, [], outcomes));
  expect(entry).toMatchObject({ outcome: 30, person: 0 });
  expect(entry.rates).toMatchObject({ agreed: 17, scored: 20, unscored: 10 });
});

it("scores an escalated task's judgment against the not enough label of the model it chose", () => {
  // Two models failed before a third verified; the judge chose the second.
  const examples = Array.makeBy(MIN_LABELS, (i) =>
    exampleOf(`e${i}`, {
      answer: rated("second"),
      question: "model",
      target: task,
      verdict: "pass",
    }),
  );
  const outcomes = Array.flatMap(examples, (example) =>
    Array.map(["first", "second"], (ran) =>
      outcome(example, { ran, type: "enough", value: "not enough" }),
    ),
  );
  const entry = only(statsOf(examples, [], outcomes));
  expect(entry.rates).toMatchObject({ agreed: 0, scored: 30, unscored: 0 });
});

it("splits a faithful question's labelled answers by what each side question read", () => {
  const side = (
    id: string,
    hash: typeof OLD,
    probability: number,
  ): StatsExample["side"][number] => ({
    answer: { probability },
    id: Slug.make(id),
    wording: `wording ${hash === NEW ? "now" : "before"}`,
    wordingHash: hash,
  });
  const given = [
    { label: yes, probability: 0.9 },
    { label: yes, probability: 0.9 },
    { label: no, probability: 0.9 },
    { label: yes, probability: 0.1 },
    { label: no, probability: 0.1 },
    { label: no, probability: 0.1 },
    { label: yes, probability: 0.5 },
  ] as const;
  const examples = Array.map(given, ({ probability }, i) =>
    exampleOf(`f${i}`, {
      question: "faithful",
      side: [side("named", NEW, probability)],
      verdict: "pass",
    }),
  );
  const people = Array.zipWith(examples, given, (example, { label }) => person(example, label));
  const [entry] = statsOf(examples, people).questions;
  expect(entry?.rates).toBeNull();
  expect(entry?.side).toEqual([
    {
      earlier: false,
      id: "named",
      whenNo: { no: 2, yes: 1 },
      whenYes: { no: 1, yes: 2 },
      wording: "wording now",
      wordingHash: NEW,
    },
  ]);
});

it("reports a reworded side question's earlier answers apart from the new wording's", () => {
  const side = (hash: typeof OLD, probability: number): StatsExample["side"][number] => ({
    answer: { probability },
    id: Slug.make("named"),
    wording: hash === NEW ? "new wording" : "old wording",
    wordingHash: hash,
  });
  const examples = [
    exampleOf("before1", { question: "faithful", side: [side(OLD, 0.9)], verdict: "pass" }),
    exampleOf("before2", { question: "faithful", side: [side(OLD, 0.9)], verdict: "pass" }),
    exampleOf("after1", { question: "faithful", side: [side(NEW, 0.9)], verdict: "pass" }),
  ];
  const labels = Array.map(examples, (example, i) => person(example, i === 0 ? no : yes));
  const [entry] = statsOf(examples, labels).questions;
  expect(entry?.side).toEqual([
    {
      earlier: false,
      id: "named",
      whenNo: { no: 0, yes: 0 },
      whenYes: { no: 0, yes: 1 },
      wording: "new wording",
      wordingHash: NEW,
    },
    {
      earlier: true,
      id: "named",
      whenNo: { no: 0, yes: 0 },
      whenYes: { no: 1, yes: 1 },
      wording: "old wording",
      wordingHash: OLD,
    },
  ]);
});

it("lists a wording only a disputed example holds, with no counts", () => {
  const example = exampleOf("a", {
    question: "faithful",
    side: [
      { answer: { probability: 0.9 }, id: Slug.make("named"), wording: "w", wordingHash: OLD },
    ],
    verdict: "pass",
  });
  const [entry] = statsOf(
    [example],
    [person(example, yes, "human:Ada"), person(example, no, "human:Grace")],
  ).questions;
  expect(entry?.side).toEqual([
    {
      earlier: true,
      id: "named",
      whenNo: { no: 0, yes: 0 },
      whenYes: { no: 0, yes: 0 },
      wording: "w",
      wordingHash: OLD,
    },
  ]);
});

it("keeps a disputed example out of the side question counts", () => {
  const example = exampleOf("a", {
    question: "faithful",
    side: [
      { answer: { probability: 0.9 }, id: Slug.make("named"), wording: "w", wordingHash: NEW },
    ],
    verdict: "pass",
  });
  const [entry] = statsOf(
    [example],
    [person(example, yes, "human:Ada"), person(example, no, "human:Grace")],
  ).questions;
  expect(entry).toMatchObject({
    disputed: 1,
    labels: 1,
    side: [{ earlier: false, whenNo: { no: 0, yes: 0 }, whenYes: { no: 0, yes: 0 } }],
  });
});

it("leaves a label whose example is unknown out, and a section and a task of one question apart", () => {
  const known = exampleOf("k", { question: "size", answer: rated("right"), verdict: "pass" });
  const alsoTask = exampleOf("t", {
    question: "size",
    answer: rated("right"),
    target: task,
    verdict: "pass",
  });
  const right = { type: "level", value: "right" } as const;
  const stray = { ...person(known, right), example: "unknown" } as Label;
  const stats = statsOf([known, alsoTask], [person(known, right), person(alsoTask, right), stray]);
  expect(Array.map(stats.questions, Struct.pick(["target", "question", "labels"]))).toEqual([
    { labels: 1, question: "size", target: "section" },
    { labels: 1, question: "size", target: "task" },
  ]);
});
