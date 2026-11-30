import { Schema } from "effect";

import { TaskId } from "./ids.ts";
import { Reasoning } from "./manifest.ts";
import { SessionId } from "./trailers.ts";

// JSON encodes negative zero as zero. Use its canonical representation on the wire.
export const Cost = Schema.NullOr(
  Schema.Finite.check(Schema.makeFilter((value) => !Object.is(value, -0))),
);
export const Harness = Schema.Struct({ name: Schema.NonEmptyString, version: Schema.String });
export type Harness = typeof Harness.Type;
const tokens = Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));
export const Usage = Schema.Struct({
  input: tokens,
  cachedInput: tokens,
  cacheWrite: tokens,
  output: tokens,
  reasoning: tokens,
});
export type Usage = typeof Usage.Type;
export const Route = Schema.Literals(["subscription", "api", "gateway", "unified"]);
export type Route = typeof Route.Type;
export const AttemptKind = Schema.Literals(["first", "retry", "escalation", "repair"]);
export type AttemptKind = typeof AttemptKind.Type;
export const FailureReason = Schema.Literals(["checks", "agent", "infra", "upstream"]);
export type FailureReason = typeof FailureReason.Type;
export const Attempt = Schema.Struct({
  task: TaskId,
  n: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  session: Schema.NullOr(SessionId),
  kind: AttemptKind,
  model: Schema.String,
  /** The concrete catalog ID the running event recorded; `null` when it recorded none. */
  modelId: Schema.NullOr(Schema.String),
  reasoning: Reasoning,
  harness: Schema.NullOr(Harness),
  startedAt: Schema.DateTimeUtcFromString,
  endedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  usage: Usage,
  cost: Cost,
  costSource: Schema.Literals(["reported", "priced", "unknown"]),
  route: Schema.NullOr(Route),
  outcome: Schema.Literals(["verified", "failed", "open"]),
  failure: Schema.NullOr(FailureReason),
}).check(
  Schema.makeFilter(({ route, cost, costSource }) =>
    route === "subscription" && (cost !== null || costSource !== "unknown")
      ? "Subscription attempts must have null cost and unknown costSource."
      : undefined,
  ),
);
export type Attempt = typeof Attempt.Type;
