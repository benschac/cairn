import {
  type Attempt,
  type Catalog,
  type NoteLabel,
  type TaskId,
  type UsageEvent,
  defaultConfig,
} from "@prddd/contract";
import { Array, DateTime, Option, Order, Record, Schema } from "effect";
import { taskCostOf } from "./attempts.ts";

export const MetricDimension = Schema.Literals(["category", "model", "reasoning", "harness"]);
export type MetricDimension = typeof MetricDimension.Type;
export interface MetricTask {
  readonly id: TaskId;
  readonly category?: string;
  readonly attempts: ReadonlyArray<Attempt>;
  readonly usageEvents: ReadonlyArray<UsageEvent>;
  readonly terminal: boolean;
  readonly holdMs?: number;
  readonly completedAt?: DateTime.Utc;
  readonly reviewLabels?: ReadonlyArray<NoteLabel>;
}
export interface Metrics {
  readonly tasks: number;
  readonly verified: number;
  readonly costPerVerified: number | null;
  readonly firstPassRate: number;
  readonly medianHoursToDone: number | null;
  readonly retryRate: number;
  readonly escalationRate: number;
  readonly terminalFailureRate: number;
  readonly costPerAttempt: number | null;
  readonly failedAttemptShare: number;
  readonly cacheUtilization: number | null;
  readonly reasoningPerVerified: number | null;
  readonly findingsPerVerified: number | null;
  readonly leftOut: { readonly attempts: number; readonly tasks: number };
}
export type MetricGroup = Partial<Record<MetricDimension, string>> & { readonly metrics: Metrics };
const ratio = (sum: number, denominator: number) => (denominator === 0 ? null : sum / denominator);
const median = (values: ReadonlyArray<number>) => {
  const sorted = Array.sort(values, Order.Number);
  if (Array.isArrayEmpty(sorted)) return null;
  const middle = Math.floor(Array.length(sorted) / 2);
  return Array.length(sorted) % 2 === 0
    ? (Array.getUnsafe(sorted, middle - 1) + Array.getUnsafe(sorted, middle)) / 2
    : Array.getUnsafe(sorted, middle);
};
const modelFailure = (attempt: Attempt) =>
  attempt.outcome === "failed" && (attempt.failure === "agent" || attempt.failure === "checks");
const modelOutcome = (attempt: Attempt) => attempt.outcome === "verified" || modelFailure(attempt);

/** Completed work is attributed to its first model, including later retries, escalations, and review costs. */
export const metricsOf = (
  tasks: ReadonlyArray<MetricTask>,
  groupBy: ReadonlyArray<MetricDimension>,
  catalog: Catalog = defaultConfig.routing.catalog,
): ReadonlyArray<MetricGroup> => {
  const records = Array.getSomes(
    Array.map(tasks, (task) => {
      if (!Array.isReadonlyArrayNonEmpty(task.attempts)) return Option.none();
      const first = Array.headNonEmpty(task.attempts);
      const last = Array.lastNonEmpty(task.attempts);
      if (last.outcome !== "verified" && !task.terminal) return Option.none();
      const identity = {
        category: task.category ?? "uncategorised",
        model: first.model,
        reasoning: first.reasoning,
        harness: first.harness?.name ?? "unknown",
      };
      const group = Record.filter(identity, (_value, key) => Array.contains(groupBy, key));
      return Option.some({ task, first, last, group });
    }),
  );
  const keyOf = Schema.encodeSync(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
  );
  const groups = Array.groupBy(records, (row) => keyOf(row.group));
  return Array.map(Record.values(groups), (rows) => {
    const n = Array.length(rows);
    let verified = 0,
      pricedVerified = 0,
      cost = 0,
      knownAttemptCost = 0,
      pricedAttempts = 0,
      leftOut = 0,
      leftOutTasks = 0;
    let passes = 0,
      evaluated = 0,
      retries = 0,
      escalations = 0,
      failed = 0,
      evaluatedAttempts = 0,
      terminals = 0;
    let input = 0,
      cached = 0,
      cacheReported = true,
      reasoning = 0,
      reasoningReported = false,
      findings = 0,
      hasLabels = false;
    const hours: Array<number> = [];
    // loop: aggregate each task's full cost into the group of its first attempt.
    for (const { task, first, last } of rows) {
      const won = last.outcome === "verified";
      if (won) {
        verified++;
        const ended = task.completedAt ?? last.endedAt;
        if (ended !== null)
          hours.push(
            Math.max(
              0,
              DateTime.toEpochMillis(ended) -
                DateTime.toEpochMillis(first.startedAt) -
                (task.holdMs ?? 0),
            ) / 3_600_000,
          );
      }
      if (task.terminal && modelFailure(last)) terminals++;
      const total = taskCostOf(task, catalog);
      if (total.unknown > 0) {
        leftOutTasks++;
        // `leftOut.attempts` counts attempts; a review's or conflict's unknown cost leaves out its task only.
        leftOut += Array.length(Array.filter(task.attempts, (attempt) => attempt.cost === null));
      } else {
        cost += total.cost;
        if (won) pricedVerified++;
      }
      if (modelOutcome(first)) {
        evaluated++;
        if (first.outcome === "verified") passes++;
      }
      // loop: infrastructure failures still contribute cost and usage, but no model failure.
      for (const attempt of task.attempts) {
        if (attempt.kind === "retry") retries++;
        if (attempt.kind === "escalation") escalations++;
        if (modelFailure(attempt)) failed++;
        if (modelOutcome(attempt)) evaluatedAttempts++;
        if (attempt.cost !== null) {
          knownAttemptCost += attempt.cost;
          pricedAttempts++;
        }
        if (attempt.usage.reasoning !== null) {
          reasoningReported = true;
          reasoning += attempt.usage.reasoning;
        }
      }
      // loop: cache utilization is cached input over all input, review and conflict sessions included.
      for (const { usage } of Array.appendAll<Attempt | UsageEvent, Attempt | UsageEvent>(
        task.attempts,
        task.usageEvents,
      )) {
        if (usage.input === null || usage.cachedInput === null) cacheReported = false;
        else {
          input += usage.input;
          cached += usage.cachedInput;
        }
      }
      const labels = task.reviewLabels ?? [];
      if (Array.isReadonlyArrayNonEmpty(labels)) hasLabels = true;
      findings += Array.length(
        Array.filter(labels, (label) => label === "breaks_spec" || label === "bug"),
      );
    }
    const metrics: Metrics = {
      tasks: n,
      verified,
      costPerVerified: ratio(cost, pricedVerified),
      firstPassRate: ratio(passes, evaluated) ?? 0,
      medianHoursToDone: median(hours),
      retryRate: retries / n,
      escalationRate: escalations / n,
      terminalFailureRate: terminals / n,
      costPerAttempt: ratio(knownAttemptCost, pricedAttempts),
      failedAttemptShare: ratio(failed, evaluatedAttempts) ?? 0,
      cacheUtilization: cacheReported ? ratio(cached, input) : null,
      reasoningPerVerified: reasoningReported ? ratio(reasoning, verified) : null,
      findingsPerVerified: hasLabels ? ratio(findings, verified) : null,
      leftOut: { attempts: leftOut, tasks: leftOutTasks },
    };
    return { ...rows[0].group, metrics };
  });
};
