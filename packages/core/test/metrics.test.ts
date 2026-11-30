import { Attempt, TaskId, UsageEvent } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Schema, Struct } from "effect";
import { metricsOf, type MetricTask } from "../src/metrics.ts";

const input = Schema.decodeUnknownSync(Attempt)({
  task: "t1",
  n: 1,
  session: null,
  kind: "first",
  model: "worker",
  modelId: "worker-v1",
  reasoning: "high",
  harness: { name: "codex", version: "1" },
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: "2026-01-01T02:00:00Z",
  usage: { input: 100, cachedInput: 40, cacheWrite: null, output: 10, reasoning: 5 },
  cost: 1,
  costSource: "reported",
  route: "api",
  outcome: "verified",
  failure: null,
});
const task = (attempts: ReadonlyArray<Attempt>, extra: Partial<MetricTask> = {}): MetricTask => ({
  id: TaskId.make("t1"),
  attempts,
  usageEvents: [],
  terminal: false,
  ...extra,
});
const metric = (tasks: ReadonlyArray<MetricTask>) =>
  Array.getUnsafe(metricsOf(tasks, []), 0).metrics;

it("counts a verified retry once and charges its failed first attempt", () => {
  const failed = Struct.assign(input, { outcome: "failed" as const, failure: "checks" as const });
  const retry = Struct.assign(input, { kind: "retry" as const, n: 2, cost: 2 });
  const result = metric([
    task([failed, retry], { holdMs: 3_600_000, reviewLabels: ["bug", "question"] }),
  ]);
  expect(result).toMatchObject({
    tasks: 1,
    verified: 1,
    costPerVerified: 3,
    costPerAttempt: 1.5,
    firstPassRate: 0,
    retryRate: 1,
    failedAttemptShare: 0.5,
    medianHoursToDone: 1,
    cacheUtilization: 0.4,
    reasoningPerVerified: 10,
    findingsPerVerified: 1,
  });
});

it("retains infrastructure cost without reducing the model's first-pass rate; excludes unknown cost", () => {
  const infra = Struct.assign(input, { outcome: "failed" as const, failure: "infra" as const });
  const result = metric([
    task([infra, Struct.assign(input, { kind: "retry" as const, n: 2 })]),
    task([input]),
    task([Struct.assign(input, { cost: null, route: "subscription" as const })]),
  ]);
  expect(result).toMatchObject({
    tasks: 3,
    verified: 3,
    firstPassRate: 1,
    costPerVerified: 1.5,
    leftOut: { tasks: 1, attempts: 1 },
  });
});

it("groups by the first attempt and attributes the PRD's three-model costs to verified tasks", () => {
  const groups = Array.flatMap(
    [
      ["A", 92, 0.46],
      ["B", 98, 0.34],
      ["C", 99, 0.85],
    ] as const,
    ([model, verified, cost]) =>
      Array.map(Array.range(1, 100), (i) =>
        task(
          [
            Struct.assign(input, {
              model,
              cost,
              outcome: i <= verified ? ("verified" as const) : ("failed" as const),
              failure: i <= verified ? null : ("agent" as const),
            }),
          ],
          { terminal: i > verified },
        ),
      ),
  );
  const answers = Array.map(
    metricsOf(groups, ["model", "category"]),
    ({ category, model, metrics }) => [
      category,
      model,
      metrics.costPerVerified?.toFixed(2),
      metrics.tasks,
    ],
  );
  expect(answers).toEqual([
    ["uncategorised", "A", "0.50", 100],
    ["uncategorised", "B", "0.35", 100],
    ["uncategorised", "C", "0.86", 100],
  ]);
});

it("reports unknown cache utilization when an attempt lacks a cache count", () => {
  const missing = Struct.assign(input, {
    usage: Struct.assign(input.usage, { cachedInput: null }),
  });
  expect(metric([task([missing])]).cacheUtilization).toBeNull();
  expect(metric([task([input, missing])]).cacheUtilization).toBeNull();
  const zero = Struct.assign(input, { usage: Struct.assign(input.usage, { cachedInput: 0 }) });
  expect(metric([task([zero])]).cacheUtilization).toBe(0);
});

it("counts a review session's input in cache utilization and its unknown cost in no attempt", () => {
  const review = Schema.decodeUnknownSync(UsageEvent)({
    kind: "usage",
    ts: "2026-01-01T01:00:00Z",
    taskId: "t1",
    session: "s_abcdef",
    purpose: "review",
    model: "worker",
    reasoning: "high",
    harness: { name: "codex", version: "1" },
    usage: { input: 100, cachedInput: 80, cacheWrite: null, output: 10, reasoning: null },
    cost: null,
    route: "subscription",
  });
  expect(metric([task([input], { usageEvents: [review] })])).toMatchObject({
    // (40 + 80) cached of (100 + 100) input
    cacheUtilization: 0.6,
    // The task is left out for the review's unknown cost; its one attempt has a known cost.
    leftOut: { tasks: 1, attempts: 0 },
  });
});
