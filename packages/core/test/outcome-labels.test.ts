import { FailureReason, Label, Reasoning, StatusEvent, TaskId } from "@prddd/contract";
import type { LabelQuestion } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Schema } from "effect";

import { attemptsOf } from "../src/attempts.ts";
import { outcomeLabelsOf, outcomeRules, type JudgedExample } from "../src/outcome-labels.ts";

const t1 = Schema.decodeSync(TaskId)("t1");
const t2 = Schema.decodeSync(TaskId)("t2");
const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-01-01T00:${minute < 10 ? "0" : ""}${minute}:00.000Z`);

const event = (
  minute: number,
  status: StatusEvent["status"],
  fields: Partial<typeof StatusEvent.Encoded> = {},
) =>
  Schema.decodeSync(StatusEvent)({
    status,
    taskId: "t1",
    ts: DateTime.formatIso(at(minute)),
    ...fields,
  });

/** An attempt on `model` at `reasoning` that starts at `minute` and ends a minute later. */
const attempt = (
  minute: number,
  model: string,
  reasoning: Reasoning,
  ended:
    | { readonly status: "done" }
    | { readonly status: "failed"; readonly failure: FailureReason },
) => [
  event(minute, "running", { model, reasoning }),
  event(minute + 1, ended.status, ended.status === "failed" ? { failure: ended.failure } : {}),
];

/** t1's `size`, `model` and `reasoning` examples, judged at `minute`. */
const examplesAt = (minute: number, suffix = ""): ReadonlyArray<JudgedExample> =>
  Array.map(["size", "model", "reasoning"] as const, (question: LabelQuestion) => ({
    at: at(minute),
    id: `${question}${suffix}`,
    question,
    target: { id: t1, kind: "task" as const },
  }));

const EXAMPLES = examplesAt(5);

const labelsOf = (
  events: ReadonlyArray<StatusEvent>,
  examples: ReadonlyArray<JudgedExample> = EXAMPLES,
) => outcomeLabelsOf([{ id: t1 }, { id: t2 }], attemptsOf(events), examples, events);

/** A label as its example, question, answer and reason. */
const read = (labels: ReadonlyArray<Label>) =>
  Array.map(labels, ({ actor, answer, example, question, reason, source, target }) => {
    expect({ actor, source, target }).toEqual({
      actor: "outcome",
      source: "outcome",
      target: { id: t1, kind: "task" },
    });
    return { answer, example, question, reason };
  });

it("a task verified on its first attempt gets size right, and model and reasoning enough for what ran (proves prd.judging-the-plan.labels.outcomes#v1)", () => {
  const labels = labelsOf(attempt(10, "sonnet", "high", { status: "done" }));
  expect(read(labels)).toEqual([
    {
      answer: { type: "level", value: "right" },
      example: "size",
      question: "size",
      reason: outcomeRules.firstVerified,
    },
    {
      answer: { ran: "sonnet", type: "enough", value: "enough" },
      example: "model",
      question: "model",
      reason: outcomeRules.firstVerified,
    },
    {
      answer: { ran: "high", type: "enough", value: "enough" },
      example: "reasoning",
      question: "reasoning",
      reason: outcomeRules.firstVerified,
    },
  ]);
  expect(Array.every(labels, Schema.is(Label))).toBe(true);
});

it("interleaved events at the same time label each task with its own model", () => {
  const labels = labelsOf(
    [
      event(10, "running", { model: "opus", taskId: "t2" }),
      event(10, "running", { model: "sonnet" }),
      event(11, "done"),
      event(11, "done", { taskId: "t2" }),
    ],
    [
      { at: at(5), id: "model-t1", question: "model", target: { id: t1, kind: "task" } },
      { at: at(5), id: "model-t2", question: "model", target: { id: t2, kind: "task" } },
    ],
  );
  expect(Array.map(labels, ({ answer, example }) => ({ answer, example }))).toEqual([
    { answer: { ran: "sonnet", type: "enough", value: "enough" }, example: "model-t1" },
    { answer: { ran: "opus", type: "enough", value: "enough" }, example: "model-t2" },
  ]);
});

it("a task that failed for checks and verified after an escalation from sonnet to opus gets model not enough for sonnet (proves prd.judging-the-plan.labels.outcomes#v2)", () => {
  const labels = labelsOf(
    Array.flatten([
      attempt(10, "sonnet", "high", { failure: "checks", status: "failed" }),
      attempt(20, "opus", "high", { status: "done" }),
    ]),
  );
  expect(read(labels)).toEqual([
    {
      answer: { ran: "sonnet", type: "enough", value: "not enough" },
      example: "model",
      question: "model",
      reason: outcomeRules.escalated,
    },
  ]);
});

it("an escalation that changes the model and raises reasoning labels only the failed model", () => {
  const labels = labelsOf(
    Array.flatten([
      attempt(10, "sonnet", "medium", { failure: "checks", status: "failed" }),
      attempt(20, "opus", "high", { status: "done" }),
    ]),
  );
  expect(read(labels)).toEqual([
    {
      answer: { ran: "sonnet", type: "enough", value: "not enough" },
      example: "model",
      question: "model",
      reason: outcomeRules.escalated,
    },
  ]);
});

it("an escalation that changes model versions under the same name gives no reasoning label", () => {
  const labels = labelsOf([
    event(10, "running", { model: "sonnet", modelId: "sonnet-v1", reasoning: "medium" }),
    event(11, "failed", { failure: "checks" }),
    event(20, "running", { model: "sonnet", modelId: "sonnet-v2", reasoning: "high" }),
    event(21, "done"),
  ]);
  expect(labels).toEqual([]);
});

it("an escalation needs a recorded model on both attempts to label reasoning", () => {
  const labels = labelsOf([
    event(10, "running", { reasoning: "medium" }),
    event(11, "failed", { failure: "checks" }),
    event(20, "running", { model: "sonnet", reasoning: "high" }),
    event(21, "done"),
  ]);
  expect(labels).toEqual([]);
});

it("an escalation that raises the level gives reasoning not enough for the level that failed for agent", () => {
  const labels = labelsOf(
    Array.flatten([
      attempt(10, "sonnet", "medium", { failure: "agent", status: "failed" }),
      attempt(20, "sonnet", "high", { status: "done" }),
    ]),
  );
  expect(read(labels)).toEqual([
    {
      answer: { ran: "medium", type: "enough", value: "not enough" },
      example: "reasoning",
      question: "reasoning",
      reason: outcomeRules.escalated,
    },
  ]);
});

it("an escalation that lowers the level on the same model gives no reasoning label", () => {
  const labels = labelsOf([
    event(10, "running", { model: "sonnet", reasoning: "high" }),
    event(11, "failed", { failure: "checks" }),
    event(20, "running", { attempt: "escalation", model: "sonnet", reasoning: "medium" }),
    event(21, "done"),
  ]);
  expect(labels).toEqual([]);
});

it("haiku failing for infra, sonnet for checks and opus verifying gives not enough for sonnet and nothing for haiku (proves prd.judging-the-plan.labels.outcomes#v2)", () => {
  const labels = labelsOf(
    Array.flatten([
      attempt(10, "haiku", "high", { failure: "infra", status: "failed" }),
      attempt(20, "sonnet", "high", { failure: "checks", status: "failed" }),
      attempt(30, "opus", "high", { status: "done" }),
    ]),
  );
  expect(read(labels)).toEqual([
    {
      answer: { ran: "sonnet", type: "enough", value: "not enough" },
      example: "model",
      question: "model",
      reason: outcomeRules.escalated,
    },
  ]);
});

it("a task a person breaks up after a failure for checks gets size too_large (proves prd.judging-the-plan.labels.outcomes#v2)", () => {
  const failed = attempt(10, "sonnet", "high", { failure: "checks", status: "failed" });
  const breakUp = event(30, "failed", { actor: "human:Ada", replacedBy: ["t2"] });
  expect(read(labelsOf(Array.append(failed, breakUp)))).toEqual([
    {
      answer: { type: "level", value: "too_large" },
      example: "size",
      question: "size",
      reason: outcomeRules.replaced,
    },
  ]);
  // Without `replacedBy`, or from the orchestrator, the same event says nothing about size.
  expect(labelsOf(Array.append(failed, event(30, "failed", { actor: "human:Ada" })))).toEqual([]);
  expect(labelsOf(Array.append(failed, event(30, "failed", { replacedBy: ["t2"] })))).toEqual([]);
});

it("a task whose only failure was infra, and that verified on a retry, gets no label from the failed attempt (proves prd.judging-the-plan.labels.outcomes#v3)", () => {
  expect(
    labelsOf(
      Array.flatten([
        attempt(10, "sonnet", "high", { failure: "infra", status: "failed" }),
        attempt(20, "sonnet", "high", { status: "done" }),
      ]),
    ),
  ).toEqual([]);
});

it("a hand-off to a person gives no model or reasoning label", () => {
  expect(
    labelsOf(
      Array.flatten([
        attempt(10, "sonnet", "high", { failure: "checks", status: "failed" }),
        [
          event(20, "running", {
            actor: "human:Ada",
            attempt: "escalation",
            model: "opus",
            reasoning: "high",
          }),
        ],
        [event(21, "done", { actor: "human:Ada" })],
      ]),
    ),
  ).toEqual([]);
});

it("a first attempt whose running event names no model or level gets size right alone", () => {
  const labels = labelsOf([event(10, "running"), event(11, "done")]);
  expect(Array.map(labels, ({ answer, question }) => ({ answer, question }))).toEqual([
    { answer: { type: "level", value: "right" }, question: "size" },
  ]);
});

it("a start a person records with its model and level still names what ran", () => {
  const labels = labelsOf([
    event(10, "running", { actor: "human:Ada", model: "sonnet", reasoning: "high" }),
    event(11, "done"),
  ]);
  expect(Array.map(labels, ({ answer, question }) => ({ answer, question }))).toEqual([
    { answer: { type: "level", value: "right" }, question: "size" },
    { answer: { ran: "sonnet", type: "enough", value: "enough" }, question: "model" },
    { answer: { ran: "high", type: "enough", value: "enough" }, question: "reasoning" },
  ]);
});

it("the event that ends a failure for checks is not its own follow-up, so it does not mark the task too large", () => {
  expect(
    labelsOf([
      event(10, "running", { model: "sonnet", reasoning: "high" }),
      event(11, "failed", { actor: "human:Ada", failure: "checks", replacedBy: ["t2"] }),
    ]),
  ).toEqual([]);
});

it("an escalation an agent opened is not a hand-off because a person's start at the same instant was ignored", () => {
  const labels = labelsOf(
    Array.flatten([
      attempt(10, "sonnet", "high", { failure: "checks", status: "failed" }),
      [
        event(20, "running", { actor: "agent:w", model: "opus", reasoning: "high" }),
        event(20, "running", { actor: "human:Ada", attempt: "escalation" }),
        event(21, "done"),
      ],
    ]),
  );
  expect(Array.map(labels, ({ answer, question }) => ({ answer, question }))).toEqual([
    { answer: { ran: "sonnet", type: "enough", value: "not enough" }, question: "model" },
  ]);
});

it("labels go on the newest example judged before the first attempt, and on none judged after it", () => {
  const events = attempt(10, "sonnet", "high", { status: "done" });
  const examples = Array.flatten([examplesAt(1, "-old"), examplesAt(5), examplesAt(15, "-late")]);
  expect(Array.map(labelsOf(events, examples), ({ example }) => example)).toEqual([
    "size",
    "model",
    "reasoning",
  ]);
  expect(labelsOf(events, examplesAt(15, "-late"))).toEqual([]);
  expect(labelsOf(events, [])).toEqual([]);
});

const Unsettled = Schema.Struct({
  failures: Schema.NonEmptyArray(
    Schema.Struct({
      failure: Schema.Literals(["infra", "upstream"]),
      model: Schema.Literals(["haiku", "sonnet", "opus"]),
      reasoning: Reasoning,
    }),
  ).check(Schema.isMaxLength(2)),
  last: Schema.Struct({
    model: Schema.Literals(["haiku", "sonnet", "opus"]),
    reasoning: Reasoning,
  }),
  end: Schema.Literals(["verified", "brokenUp", "open"]),
});

it.prop(
  "no task whose failed attempts are all infra or upstream gets a label from those attempts",
  [Unsettled],
  ([{ end, failures, last }]) => {
    const failed = Array.flatMap(failures, ({ failure, model, reasoning }, i) =>
      attempt(10 + i * 10, model, reasoning, { failure, status: "failed" }),
    );
    const ending =
      end === "verified"
        ? attempt(40, last.model, last.reasoning, { status: "done" })
        : end === "brokenUp"
          ? [event(40, "failed", { actor: "human:Ada", replacedBy: ["t2"] })]
          : [event(40, "running", { model: last.model, reasoning: last.reasoning })];
    expect(labelsOf(Array.appendAll(failed, ending))).toEqual([]);
  },
);
