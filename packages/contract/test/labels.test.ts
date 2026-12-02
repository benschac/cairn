import { expect, it } from "@effect/vitest";
import { DateTime, Exit, Option, Schema } from "effect";

import { JudgmentTarget, Label, labelQuestionOf } from "../src/index.ts";

const encode = Schema.encodeSync(Schema.fromJsonString(Label));
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Label));
const refused = (input: unknown) => Exit.isFailure(Schema.decodeUnknownExit(Label)(input));

const base = {
  example: "ex1",
  target: { kind: "task", id: "t3" },
  source: "person",
  actor: "human:Ada",
  at: "2026-01-01T00:00:00.000Z",
  reason: null,
};

it.prop("a label survives a round trip through JSON", [Label], ([label]) => {
  // Compare the JSON text: JSON has no -0, so a generated -0 would fail toEqual for no real reason.
  const json = encode(label);
  expect(encode(decode(json))).toBe(json);
});

it("a person's size label on a task keeps its question, target, answer, source, actor and time", () => {
  const label = Schema.decodeUnknownSync(Label)({
    ...base,
    question: "size",
    answer: { type: "level", value: "too_large" },
  });
  expect(label.question).toBe("size");
  expect(label.target).toEqual({ kind: "task", id: "t3" });
  expect(label.answer).toEqual({ type: "level", value: "too_large" });
  expect(label.source).toBe("person");
  expect(label.actor).toBe("human:Ada");
  expect(DateTime.formatIso(label.at)).toBe("2026-01-01T00:00:00.000Z");
});

it("a level or option question never holds a yes or no", () => {
  const yes = { type: "yesNo", value: "yes" };
  expect(refused({ ...base, question: "reasoning", answer: yes })).toBe(true);
  expect(refused({ ...base, question: "size", answer: yes })).toBe(true);
  expect(refused({ ...base, question: "model", answer: { type: "yesNo" } })).toBe(true);
  expect(refused({ ...base, question: "model", answer: yes })).toBe(true);
  expect(
    refused({ ...base, question: "faithful", answer: { type: "level", value: "right" } }),
  ).toBe(true);
});

it("a model option, a size level and a risk level decode", () => {
  const option = { type: "option", value: "sonnet" };
  const level = { type: "level", value: "right" };
  expect(refused({ ...base, question: "model", answer: option })).toBe(false);
  expect(
    refused({
      ...base,
      target: { kind: "section", id: "spec.a.b" },
      question: "size",
      answer: level,
    }),
  ).toBe(false);
  expect(refused({ ...base, question: "risk", answer: { type: "level", value: "high" } })).toBe(
    false,
  );
});

it("an enough answer is for model and reasoning only", () => {
  const enough = { type: "enough", ran: "sonnet", value: "enough" };
  const outcome = {
    ...base,
    source: "outcome",
    actor: "outcome",
    reason: "verified on its first attempt",
  };
  expect(refused({ ...outcome, question: "model", answer: enough })).toBe(false);
  expect(refused({ ...outcome, question: "reasoning", answer: enough })).toBe(false);
  expect(refused({ ...base, question: "model", answer: enough })).toBe(true);
  expect(refused({ ...outcome, question: "size", answer: enough })).toBe(true);
  expect(refused({ ...outcome, question: "faithful", answer: enough })).toBe(true);
});

it("a size label needs a section or a task", () => {
  const level = { type: "level", value: "right" };
  expect(refused({ ...base, target: { kind: "stack" }, question: "size", answer: level })).toBe(
    true,
  );
  expect(refused({ ...base, target: { kind: "stack" }, question: "risk", answer: level })).toBe(
    false,
  );
});

it("labelQuestionOf names the answer type of each labelled question", () => {
  const task = Schema.decodeUnknownSync(JudgmentTarget)({ kind: "task", id: "t3" });
  const type = (question: Parameters<typeof labelQuestionOf>[1]) =>
    Option.map(labelQuestionOf(task, question), (found) => found.answerType);
  expect(type("faithful")).toEqual(Option.some("yesNo"));
  expect(type("size")).toEqual(Option.some("level"));
  expect(type("model")).toEqual(Option.some("option"));
  expect(type("history")).toEqual(Option.none());
  expect(Option.isNone(labelQuestionOf({ kind: "stack" }, "size"))).toBe(true);
});
