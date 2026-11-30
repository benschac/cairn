import { Catalog, Config, StatusEvent, defaultConfig } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Schema } from "effect";
import { attemptsFor, attemptsOf, taskCostOf } from "../src/attempts.ts";

const status = (
  second: number,
  state: StatusEvent["status"],
  extra: Record<string, unknown> = {},
) =>
  Schema.decodeUnknownSync(StatusEvent)({
    taskId: "t1",
    ts: `2026-01-01T00:00:${second < 10 ? "0" : ""}${second}Z`,
    status: state,
    ...extra,
  });
const usage = { input: 100, cachedInput: 20, output: 30, cacheWrite: null, reasoning: 14 };
const catalog = Schema.decodeUnknownSync(Catalog)({
  version: "fixture",
  models: [
    {
      name: "worker",
      id: "worker-v1",
      description: "worker",
      provider: "test",
      harnesses: [],
      reasoning: ["high"],
      routes: ["api"],
      prices: [
        {
          effective: "2025-01-01",
          source: "fixture",
          inputPerMTok: 1,
          cachedInputPerMTok: 0.5,
          outputPerMTok: 3,
        },
      ],
    },
  ],
});

it.prop(
  "each valid running and closing pair produces one attempt in chronological order",
  [Schema.Array(Schema.Boolean).check(Schema.isMaxLength(12))],
  ([outcomes]) => {
    const config = Schema.decodeUnknownSync(Config)({ attempts: { maxAttempts: 100 } });
    const events = Array.flatMap(outcomes, (ok, i) => [
      status(i * 2, "running", { model: "worker", reasoning: "high" }),
      status(i * 2 + 1, ok ? "done" : "failed"),
    ]);
    const derived = attemptsOf(Array.reverse(events), catalog, config);
    const attempts = derived.t1 ?? [];
    expect(Array.map(attempts, (a) => a.outcome)).toEqual(
      Array.map(outcomes, (ok) => (ok ? "verified" : "failed")),
    );
    expect(Array.map(attempts, (a) => a.n)).toEqual(Array.map(outcomes, (_, i) => i + 1));
  },
);

it("prices dated usage once, retains failed infrastructure work and keeps subscription cost unknown", () => {
  const result = attemptsFor(
    [
      status(0, "running", { model: "worker", reasoning: "high", route: "api" }),
      status(1, "failed", { failure: "infra", usage }),
      status(2, "running", { model: "different", reasoning: "high", route: "subscription" }),
      status(3, "done", { usage, cost: null }),
    ],
    catalog,
    defaultConfig.attempts,
  );
  expect(
    Array.map(result.attempts, ({ kind, cost, costSource, failure }) => ({
      kind,
      cost,
      costSource,
      failure,
    })),
  ).toEqual([
    { kind: "first", cost: 0.00018, costSource: "priced", failure: "infra" },
    { kind: "escalation", cost: null, costSource: "unknown", failure: null },
  ]);
  expect(taskCostOf(result)).toEqual({ cost: 0.00018, unknown: 1 });
});

it("applies a task cost override and verifies the gated hand-off without charging an extra attempt", () => {
  const config = Schema.decodeUnknownSync(Config)({
    attempts: { tasks: { t1: { maxCostUsd: 0.3 } } },
  });
  const result = attemptsFor(
    [status(0, "running"), status(1, "failed", { cost: 0.3 }), status(2, "running")],
    catalog,
    config.attempts,
  );
  expect([result.terminal, Array.length(result.attempts), Array.length(result.pastLimit)]).toEqual([
    true,
    1,
    1,
  ]);
  const gated = attemptsFor(
    [status(0, "running"), status(1, "blocked_on_human")],
    catalog,
    config.attempts,
    undefined,
    true,
  );
  expect(Array.map(gated.attempts, (a) => a.outcome)).toEqual(["verified"]);
});
