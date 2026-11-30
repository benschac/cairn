import { type Judgment } from "@prddd/contract";
import { metricsOf, type MetricTask } from "@prddd/core/metrics";
import { attemptsFor, taskCostOf } from "@prddd/core/attempts";
import type { Config } from "@prddd/contract";
import { Array, Console, DateTime, Effect, Option, Record, Result, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { loadManifest, loadEvents, loadConfig, loadJudgments } from "../workspace.ts";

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
  recommended: Schema.String,
  ran: Schema.String,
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
type Report = typeof StatsReport.Type;
const dims = ["category", "model", "reasoning", "harness"] as const;
export const statsOf = (
  all: ReadonlyArray<MetricTask>,
  judgments: ReadonlyArray<Judgment>,
  config: Config,
  options: { readonly category?: string; readonly since?: DateTime.Utc },
): Report => {
  const tasks = Array.filter(all, (t) =>
    Option.exists(
      Array.head(t.attempts),
      (first) =>
        (options.category === undefined || (t.category ?? "uncategorised") === options.category) &&
        (options.since === undefined ||
          DateTime.toEpochMillis(first.startedAt) >= DateTime.toEpochMillis(options.since)),
    ),
  );
  const groups = Array.map(metricsOf(tasks, dims, config.routing.catalog), (g) => {
    const category = g.category ?? "uncategorised",
      model = g.model ?? "unknown",
      reasoning = g.reasoning ?? "unknown",
      harness = g.harness ?? "unknown";
    const members = Array.filter(
      tasks,
      (t) =>
        Option.exists(
          Array.head(t.attempts),
          (a) =>
            (t.category ?? "uncategorised") === category &&
            a.model === model &&
            a.reasoning === reasoning &&
            (a.harness?.name ?? "unknown") === harness,
        ) &&
        (t.terminal || Option.exists(Array.last(t.attempts), (a) => a.outcome === "verified")),
    );
    const activities = Array.flatMap(members, (t) => Array.appendAll(t.attempts, t.usageEvents));
    const sum = (key: "input" | "cachedInput" | "cacheWrite" | "output" | "reasoning") => {
      const values = Array.filterMap(activities, (a) =>
        a.usage[key] === null ? Result.failVoid : Result.succeed(a.usage[key]),
      );
      return Array.isReadonlyArrayEmpty(values) ? null : Array.reduce(values, 0, (s, v) => s + v);
    };
    return {
      category,
      model,
      reasoning,
      harness,
      metrics: g.metrics,
      tokens: {
        input: sum("input"),
        cachedInput: sum("cachedInput"),
        cacheWrite: sum("cacheWrite"),
        output: sum("output"),
        reasoning: sum("reasoning"),
      },
      leftOutReasons: Array.dedupe(
        Array.filterMap(activities, (a) =>
          a.cost === null || a.cost === undefined
            ? Result.succeed(a.route === "subscription" ? "subscription" : "unpriced")
            : Result.failVoid,
        ),
      ),
    };
  });
  const rows = Array.filterMap(judgments, (j) => {
    const r = j.recommendation;
    if (j.target.kind !== "task" || j.question !== "history" || r === undefined)
      return Result.failVoid;
    const id = j.target.id;
    const t = Option.getOrUndefined(Array.findFirst(tasks, (item) => item.id === id));
    if (t === undefined || !Array.isReadonlyArrayNonEmpty(t.attempts)) return Result.failVoid;
    const first = Array.headNonEmpty(t.attempts),
      last = Array.lastNonEmpty(t.attempts);
    const estimated = Array.findFirst(
      j.history?.candidates ?? [],
      (c) => c.model === r.modelId && c.reasoning === r.reasoning,
    );
    const total = taskCostOf(t, config.routing.catalog);
    return Result.succeed({
      applied: r.applied,
      row: {
        task: id,
        from: r.alternative?.model ?? first.model,
        recommended: r.modelId,
        ran: first.model,
        estimated: Option.getOrNull(Option.map(estimated, (x) => x.costPerVerified)),
        cost: total.unknown === 0 ? total.cost : null,
        attempts: Array.length(t.attempts),
        verified: last.outcome === "verified",
      },
    });
  });
  return {
    groups,
    routed: Array.filterMap(rows, (v) => (v.applied ? Result.succeed(v.row) : Result.failVoid)),
    shadow: Array.filterMap(rows, (v) => (v.applied ? Result.failVoid : Result.succeed(v.row))),
  };
};
const dollars = (n: number | null) => (n === null ? "unknown" : "$" + n.toFixed(2));
const pct = (n: number | null) => (n === null ? "unknown" : Math.round(100 * n) + "%");
export const statsLines = (report: Report) => {
  const categories = Array.flatMap(
    Record.toEntries(Array.groupBy(report.groups, (g) => g.category)),
    ([category, groups]) =>
      Array.appendAll(
        [
          category,
          "  model  reasoning  harness  tasks  cost/verified  first pass  hours  retry  escalate  terminal  cache  left out  tokens (input/output)",
        ],
        Array.map(groups, (g) => {
          const m = g.metrics;
          const reasons = Array.isReadonlyArrayEmpty(g.leftOutReasons)
            ? "none"
            : Array.join(g.leftOutReasons, ", ");
          return `  ${g.model}  ${g.reasoning}  ${g.harness}  ${m.tasks} tasks  ${dollars(m.costPerVerified)}  ${pct(m.firstPassRate)}  ${m.medianHoursToDone?.toFixed(1) ?? "unknown"}  ${m.retryRate.toFixed(2)}  ${m.escalationRate.toFixed(2)}  ${pct(m.terminalFailureRate)}  ${pct(m.cacheUtilization)}  ${m.leftOut.attempts} attempts (${reasons})  ${g.tokens.input ?? "unknown"}/${g.tokens.output ?? "unknown"}`;
        }),
      ),
  );
  const routes = Array.flatMap(["routed", "shadow"] as const, (name) =>
    Array.isReadonlyArrayEmpty(report[name])
      ? []
      : Array.prepend(
          Array.map(
            report[name],
            (r) =>
              `  ${r.task}  ${r.from} → ${r.recommended}  ran ${r.ran}  estimated ${dollars(r.estimated)}  cost ${dollars(r.cost)}  (${r.attempts} attempts, ${r.verified ? "verified" : "unverified"})`,
          ),
          name,
        ),
  );
  return Array.appendAll(categories, routes);
};
export const stats = Effect.fn("stats")(function* (options: {
  readonly category?: string;
  readonly since?: DateTime.Utc;
  readonly json: boolean;
}) {
  const [manifest, events, config, judgments] = yield* Effect.all([
    loadManifest,
    loadEvents,
    loadConfig,
    loadJudgments,
  ]);
  const byTask = Array.groupBy(events, (e) => e.taskId as string);
  const tasks = Array.map(manifest.tasks, (t) => ({
    ...t,
    ...attemptsFor(
      byTask[t.id] ?? [],
      config.routing.catalog,
      config.attempts,
      t,
      t.humanGate.required,
    ),
  }));
  const report = statsOf(tasks, Option.getOrUndefined(judgments)?.judgments ?? [], config, options);
  if (options.json)
    yield* Schema.encodeEffect(Schema.fromJsonString(StatsReport))(report).pipe(
      Effect.andThen(Console.log),
    );
  else yield* Effect.forEach(statsLines(report), Console.log, { discard: true });
  return report;
});
export const statsCommand = Command.make(
  "stats",
  {
    category: Flag.String("category").pipe(
      Flag.optional,
      Flag.withDescription("Show one category"),
    ),
    since: Flag.String("since").pipe(
      Flag.withSchema(Schema.DateTimeUtcFromString),
      Flag.optional,
      Flag.withDescription("Count first attempts starting on or after this date"),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Print the outcome report as JSON"),
    ),
  },
  ({ category, since, json }) =>
    stats({
      ...Option.match(category, { onNone: () => ({}), onSome: (value) => ({ category: value }) }),
      ...Option.match(since, { onNone: () => ({}), onSome: (value) => ({ since: value }) }),
      json,
    }).pipe(Effect.asVoid),
).pipe(Command.withDescription("Report local task outcomes and routing decisions"));
