import type {
  Attempt,
  Event,
  JudgmentTarget,
  Label,
  LabelQuestion,
  StatusEvent,
  TaskId,
} from "@prddd/contract";
import { Label as LabelSchema, Reasoning } from "@prddd/contract";
import { Array, DateTime, Equal, Option, Order, Record, Schema, String } from "effect";

import { EventOrder } from "./event-order.ts";

/** A stored `judge_examples` row, as far as an outcome label needs it. */
export interface JudgedExample {
  readonly at: DateTime.Utc;
  /** The `judge_examples` row. */
  readonly id: string;
  readonly question: LabelQuestion;
  readonly target: JudgmentTarget;
}

/** The rule each outcome label carries as its `reason`. */
export const outcomeRules = {
  escalated: "failed for checks or agent, and a later escalation verified",
  firstVerified: "verified on its first attempt",
  replaced: "failed for checks or agent, and a person broke it into smaller tasks",
} as const;

/** What an outcome settles about a task, before it is put on an example. */
type Settled =
  | {
      readonly at: DateTime.Utc;
      readonly question: "size";
      readonly reason: string;
      readonly value: "right" | "too_large";
    }
  | {
      readonly at: DateTime.Utc;
      readonly question: "model" | "reasoning";
      readonly ran: string;
      readonly reason: string;
      readonly value: "enough" | "not enough";
    };

const reasoningOrder = Order.mapInput(Order.Number, (level: Reasoning) =>
  Option.getOrElse(
    Array.findFirstIndex(Reasoning.literals, (literal) => literal === level),
    () => 0,
  ),
);
const byJudged = Order.mapInput(DateTime.Order, (example: JudgedExample) => example.at);
const sameLabel = Schema.toEquivalence(LabelSchema);
const byHuman = String.startsWith("human:");

/** A failure an outcome can settle a question on; `infra` and `upstream` never do. */
const settles = (attempt: Attempt) =>
  attempt.outcome === "failed" && (attempt.failure === "checks" || attempt.failure === "agent");

/**
 * What an attempt ran with, as the `running` event that opened it names them: the first one at its
 * start in the order the task machine reads events. None for a hand-off to a person (a `running`
 * event with a `human:` actor and `attempt: "escalation"`), which changes neither the model nor
 * the reasoning, and none for a value the event leaves out.
 */
const ranWith = (lifecycle: ReadonlyArray<StatusEvent>, attempt: Attempt) => {
  const opened = Array.findFirst(
    lifecycle,
    (event) => event.status === "running" && DateTime.Equivalence(event.ts, attempt.startedAt),
  ).pipe(Option.filter((event) => !(byHuman(event.actor) && event.attempt === "escalation")));
  return {
    model: Option.flatMap(opened, (event) => Option.fromUndefinedOr(event.model)),
    modelId: Option.flatMap(opened, (event) => Option.fromUndefinedOr(event.modelId)),
    reasoning: Option.flatMap(opened, (event) => Option.fromUndefinedOr(event.reasoning)),
  };
};

const endOf = (attempt: Attempt) =>
  Option.getOrElse(Option.fromNullOr(attempt.endedAt), () => attempt.startedAt);

const firstVerified = (
  lifecycle: ReadonlyArray<StatusEvent>,
  first: Attempt,
): ReadonlyArray<Settled> => {
  if (first.outcome !== "verified") return [];
  const at = endOf(first);
  const reason = outcomeRules.firstVerified;
  const ran = ranWith(lifecycle, first);
  const settled: ReadonlyArray<Option.Option<Settled>> = [
    Option.some({ at, question: "size", reason, value: "right" }),
    Option.map(ran.model, (model) => ({
      at,
      question: "model" as const,
      ran: model,
      reason,
      value: "enough" as const,
    })),
    Option.map(ran.reasoning, (level) => ({
      at,
      question: "reasoning" as const,
      ran: level,
      reason,
      value: "enough" as const,
    })),
  ];
  return Array.getSomes(settled);
};

/**
 * `not enough` for what `failed` ran with, when the attempt that verified after it is an
 * escalation that changed the model or raised the level on the same recorded model.
 */
const escalated = (
  lifecycle: ReadonlyArray<StatusEvent>,
  attempts: ReadonlyArray<Attempt>,
  failed: Attempt,
): ReadonlyArray<Settled> =>
  Option.match(
    Array.findFirst(attempts, (attempt) => attempt.n > failed.n && attempt.outcome === "verified"),
    {
      onNone: () => [],
      onSome: (verified) => {
        if (verified.kind !== "escalation") return [];
        const at = endOf(verified);
        const reason = outcomeRules.escalated;
        const was = ranWith(lifecycle, failed);
        const now = ranWith(lifecycle, verified);
        const models = Option.all([was.model, now.model]);
        const settled: ReadonlyArray<Option.Option<Settled>> = [
          models.pipe(
            Option.filter(([before, after]) => before !== after),
            Option.map(([before]) => ({
              at,
              question: "model" as const,
              ran: before,
              reason,
              value: "not enough" as const,
            })),
          ),
          Option.all([models, was.reasoning, now.reasoning]).pipe(
            Option.filter(
              ([[beforeModel, afterModel], before, after]) =>
                beforeModel === afterModel &&
                Equal.equals(was.modelId, now.modelId) &&
                Order.isGreaterThan(reasoningOrder)(after, before),
            ),
            Option.map(([, before]) => ({
              at,
              question: "reasoning" as const,
              ran: before,
              reason,
              value: "not enough" as const,
            })),
          ),
        ];
        return Array.getSomes(settled);
      },
    },
  );

/**
 * `too_large` when a person broke the task up after an attempt that failed for checks or agent:
 * a `failed` event from a person that carries `replacedBy` and comes after the event that ended
 * that attempt, so the event that ended it never counts as its own follow-up.
 */
const replaced = (
  lifecycle: ReadonlyArray<StatusEvent>,
  failures: ReadonlyArray<Attempt>,
): ReadonlyArray<Settled> => {
  const ended = Array.getSomes(
    Array.map(failures, (failed) =>
      Array.findFirstIndex(
        lifecycle,
        (event) => event.status === "failed" && DateTime.Equivalence(event.ts, endOf(failed)),
      ),
    ),
  );
  return Option.match(
    Array.findFirst(
      lifecycle,
      (event, place) =>
        event.status === "failed" &&
        byHuman(event.actor) &&
        Array.isReadonlyArrayNonEmpty(
          Option.getOrElse(Option.fromUndefinedOr(event.replacedBy), () => []),
        ) &&
        Array.some(ended, (end) => place > end),
    ),
    {
      onNone: () => [],
      onSome: (event) => [
        { at: event.ts, question: "size", reason: outcomeRules.replaced, value: "too_large" },
      ],
    },
  );
};

const labelOf = (example: JudgedExample, task: TaskId, settled: Settled): Label => {
  const common = {
    actor: "outcome",
    at: settled.at,
    example: example.id,
    reason: settled.reason,
    source: "outcome",
    target: { id: task, kind: "task" },
  } as const;
  return settled.question === "size"
    ? { ...common, answer: { type: "level", value: settled.value }, question: "size" }
    : {
        ...common,
        answer: { type: "enough", ran: settled.ran, value: settled.value },
        question: settled.question,
      };
};

/**
 * The labels a task's attempts settle (`spec.judging.labels.outcome-labels`), read in order:
 *
 * - a first attempt that verified gives `size` `right`, and `model` and `reasoning` `enough`
 *   for what it ran with;
 * - an attempt that failed for `checks` or `agent`, followed by an escalation that verified, gives
 *   `model` `not enough` for its model when the escalation changed the model, and `reasoning`
 *   `not enough` for its level when the escalation raised the level on the same recorded model name and ID (if present);
 * - an attempt that failed for `checks` or `agent`, followed by a `failed` event from a person that
 *   carries `replacedBy`, gives `size` `too_large`;
 * - an attempt that failed for `infra` or `upstream` gives nothing.
 *
 * A `model` or `reasoning` label names only what the `running` event that opened an attempt named,
 * and a hand-off to a person gives neither.
 *
 * Each label goes on the task's newest example of its question judged before the first attempt
 * started; without one, the task gets no label for that question.
 */
export const outcomeLabelsOf = (
  tasks: ReadonlyArray<{ readonly id: TaskId }>,
  attempts: Record.ReadonlyRecord<string, ReadonlyArray<Attempt>>,
  examples: ReadonlyArray<JudgedExample>,
  events: ReadonlyArray<Event>,
): ReadonlyArray<Label> => {
  const statusByTask = Array.groupBy(
    Array.filter(events, (event): event is StatusEvent => event.kind !== "usage"),
    (event): string => event.taskId,
  );
  return Array.flatMap(tasks, ({ id }) => {
    const ran = Option.getOrElse(Record.get(attempts, id), () => []);
    return Option.match(Array.head(ran), {
      onNone: () => [],
      onSome: (first) => {
        const lifecycle = Array.sort(
          Option.getOrElse(Record.get(statusByTask, id), () => []),
          EventOrder,
        );
        const failures = Array.filter(ran, settles);
        const settled = Array.flatten([
          firstVerified(lifecycle, first),
          Array.flatMap(failures, (failed) => escalated(lifecycle, ran, failed)),
          replaced(lifecycle, failures),
        ]);
        const exampleOf = (question: LabelQuestion) =>
          Array.last(
            Array.sort(
              Array.filter(
                examples,
                (example) =>
                  example.question === question &&
                  example.target.kind === "task" &&
                  example.target.id === id &&
                  DateTime.isLessThan(example.at, first.startedAt),
              ),
              byJudged,
            ),
          );
        return Array.dedupeWith(
          Array.getSomes(
            Array.map(settled, (outcome) =>
              Option.map(exampleOf(outcome.question), (example) => labelOf(example, id, outcome)),
            ),
          ),
          sameLabel,
        );
      },
    });
  });
};
