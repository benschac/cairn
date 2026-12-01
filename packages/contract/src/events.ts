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
 * The statuses an event may report: every task status but `landed`. A task lands only when the
 * base branch reaches a commit of its own, a fact about Git that no event can state.
 */
export const EventStatus = TaskStatus.pick([
  "pending",
  "running",
  "blocked_on_human",
  "failed",
  "done",
]);
export type EventStatus = typeof EventStatus.Type;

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
  status: EventStatus,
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

export const Event = Schema.Union([StatusEvent, UsageEvent]);
export type Event = typeof Event.Type;

export const EventJson = Schema.fromJsonString(Event);
