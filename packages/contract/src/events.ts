import { Effect, Predicate, Schema } from "effect";

import { AttemptKind, Cost, FailureReason, Harness, Route, Usage } from "./attempts.ts";
import { SessionId } from "./trailers.ts";
import { TaskId } from "./ids.ts";
import { Reasoning, TaskStatus } from "./manifest.ts";

/**
 * Who wrote an event. Only a `human:` actor can move a task out of
 * `blocked_on_human`.
 */
export const Actor = Schema.Union([
  Schema.Literal("orchestrator"),
  Schema.TemplateLiteral(["human:", Schema.String]),
  Schema.TemplateLiteral(["agent:", Schema.String]),
]);
export type Actor = typeof Actor.Type;

const subscriptionCost = Schema.makeFilter<{
  readonly route?: Route;
  readonly cost?: number | null;
}>(
  ({ route, cost }) =>
    route === "subscription" && Predicate.isNumber(cost)
      ? "Subscription events must omit cost or report null."
      : undefined,
  {
    toJsonSchema: () => ({
      not: {
        required: ["route", "cost"],
        properties: { route: { const: "subscription" }, cost: { type: "number" } },
      },
    }),
  },
);

/**
 * One line of `events.jsonl`.
 *
 * Decoding fills the defaults: a missing `v` is `1` and a missing `actor` is
 * `"orchestrator"`. Encoding writes them out, so a decoded event re-encodes
 * with `v` and `actor` present. `ts` decodes to a `DateTime.Utc`.
 *
 * `model` and `reasoning` belong on a `running` event: what the task was
 * started with. They are optional, and ignored on any other status. `modelId`
 * is the concrete catalog ID that `model` ran as (`claude-sonnet-5-5` for
 * `sonnet`); routing from history ranks only on it, so a new version of a
 * model starts with no history.
 *
 * `replacedBy` belongs on a `failed` event a person writes when they break the
 * task into smaller ones: the tasks that take its place.
 */
export const StatusEvent = Schema.Struct({
  kind: Schema.optionalKey(Schema.Literal("status")),
  session: Schema.optionalKey(SessionId),
  harness: Schema.optionalKey(Harness),
  attempt: Schema.optionalKey(AttemptKind),
  usage: Schema.optionalKey(Usage),
  cost: Schema.optionalKey(Cost),
  route: Schema.optionalKey(Route),
  failure: Schema.optionalKey(FailureReason),
  actor: Actor.annotate({ default: "orchestrator" as const }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("orchestrator" as const)),
  ),
  detail: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.NonEmptyString),
  modelId: Schema.optionalKey(Schema.NonEmptyString),
  reasoning: Schema.optionalKey(Reasoning),
  replacedBy: Schema.optionalKey(Schema.Array(TaskId)),
  status: TaskStatus,
  taskId: TaskId,
  ts: Schema.DateTimeUtcFromString,
  v: Schema.Literal(1)
    .annotate({ default: 1 as const })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1 as const))),
}).check(subscriptionCost);
export type StatusEvent = typeof StatusEvent.Type;

export const UsageEvent = Schema.Struct({
  kind: Schema.Literal("usage"),
  ts: StatusEvent.fields.ts,
  taskId: TaskId,
  v: StatusEvent.fields.v,
  session: SessionId,
  purpose: Schema.Literals(["review", "conflict"]),
  model: Schema.String,
  reasoning: Reasoning,
  harness: Harness,
  usage: Usage,
  cost: Cost,
  route: Route,
}).check(subscriptionCost);
export type UsageEvent = typeof UsageEvent.Type;

/**
 * What the orchestrator did about a conflict (see
 * `spec.orchestrator-adapter.conflict-aware-running`): held a ready task back, released it, told two
 * running tasks they change the same lines, or restacked a stack after another landed.
 */
export const ConflictAction = Schema.Literals(["hold", "release", "notice", "restack"]);
export type ConflictAction = typeof ConflictAction.Type;

/**
 * A hold, release, notice or restack the orchestrator wrote. `other` is the task a hold waits on, or
 * the one the task conflicts with; `first`, on a notice, the task that lands first. `score` is the
 * pair's score at that moment, and `conflicted`, on a restack, whether git stopped on `files`. A
 * held task stays `pending`: the event changes no status.
 */
export const ConflictEvent = Schema.Struct({
  kind: Schema.Literal("conflict"),
  v: StatusEvent.fields.v,
  ts: StatusEvent.fields.ts,
  taskId: TaskId,
  action: ConflictAction,
  other: Schema.NullOr(TaskId),
  first: Schema.NullOr(TaskId),
  files: Schema.Array(Schema.String),
  /** In [0, 1]; `-0` is refused, since a JSON line writes it as `0`. */
  score: Schema.Finite.check(
    Schema.isBetween({ maximum: 1, minimum: 0 }),
    Schema.makeFilter((value) => !Object.is(value, -0)),
  ),
  conflicted: Schema.optionalKey(Schema.Boolean),
  detail: Schema.String,
});
export type ConflictEvent = typeof ConflictEvent.Type;

export const Event = Schema.Union([StatusEvent, UsageEvent, ConflictEvent]);
export type Event = typeof Event.Type;

/** An event in a task's timeline: what moved its status, and what the orchestrator did about its conflicts. */
export const TaskEvent = Schema.Union([StatusEvent, ConflictEvent]);
export type TaskEvent = typeof TaskEvent.Type;

/** A status event: one with no `kind`, or `kind: "status"`. */
export const isStatusEvent = (event: Event): event is StatusEvent =>
  event.kind !== "usage" && event.kind !== "conflict";

export const EventJson = Schema.fromJsonString(Event);
