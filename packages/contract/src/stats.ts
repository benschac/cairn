import { Schema } from "effect";

const nullable = Schema.NullOr(Schema.Finite);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Metrics = Schema.Struct({
  tasks: count,
  verified: count,
  costPerVerified: nullable,
  firstPassRate: Schema.Finite,
  medianHoursToDone: nullable,
  retryRate: Schema.Finite,
  escalationRate: Schema.Finite,
  terminalFailureRate: Schema.Finite,
  costPerAttempt: nullable,
  failedAttemptShare: Schema.Finite,
  cacheUtilization: nullable,
  reasoningPerVerified: nullable,
  findingsPerVerified: nullable,
  leftOut: Schema.Struct({ attempts: count, tasks: count }),
});
const Routing = Schema.Struct({
  task: Schema.String,
  from: Schema.String,
  fromReasoning: Schema.String,
  recommended: Schema.String,
  recommendedReasoning: Schema.String,
  /** The harness history recommended; `null` when the judgment names none. */
  recommendedHarness: Schema.NullOr(Schema.String),
  ran: Schema.String,
  ranReasoning: Schema.String,
  /** The harness the first attempt ran on; `null` when its events named none. */
  ranHarness: Schema.NullOr(Schema.String),
  estimated: nullable,
  cost: nullable,
  attempts: count,
  verified: Schema.Boolean,
});
const Group = Schema.Struct({
  category: Schema.String,
  model: Schema.String,
  reasoning: Schema.String,
  harness: Schema.String,
  metrics: Metrics,
  tokens: Schema.Struct({
    input: nullable,
    cachedInput: nullable,
    cacheWrite: nullable,
    output: nullable,
    reasoning: nullable,
  }),
  leftOutReasons: Schema.Array(Schema.String),
});
export const StatsReport = Schema.Struct({
  groups: Schema.Array(Group),
  routed: Schema.Array(Routing),
  shadow: Schema.Array(Routing),
});
export type StatsReport = typeof StatsReport.Type;
