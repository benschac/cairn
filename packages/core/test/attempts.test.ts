import { Catalog, Config, StatusEvent, TaskId, defaultConfig } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Option, Schema } from "effect";
import { initialTransition } from "xstate";
import { attemptsFor, attemptsOf, taskCostOf } from "../src/attempts.ts";
import { statusOf, stepOf, taskMachine } from "../src/task-machine.ts";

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
const t1 = Schema.decodeSync(TaskId)("t1");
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
    // The task machine starts a task again only after a failure, so a run after `done` is ignored.
    const started = Option.match(
      Array.findFirstIndex(outcomes, (ok) => ok),
      { onNone: () => outcomes, onSome: (i) => Array.take(outcomes, i + 1) },
    );
    expect(Array.map(attempts, (a) => a.outcome)).toEqual(
      Array.map(started, (ok) => (ok ? "verified" : "failed")),
    );
    expect(Array.map(attempts, (a) => a.n)).toEqual(Array.map(started, (_, i) => i + 1));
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

it("opens an attempt only on a running event the task machine accepts", () => {
  const worker = { model: "worker", reasoning: "high" };
  const restarted = attemptsFor(
    [status(0, "running", worker), status(1, "running", worker), status(2, "done")],
    catalog,
    defaultConfig.attempts,
  );
  expect(Array.map(restarted.attempts, ({ n, kind, outcome }) => ({ n, kind, outcome }))).toEqual([
    { n: 1, kind: "first", outcome: "verified" },
  ]);
  const stray = attemptsFor(
    [status(0, "running", worker), status(1, "done"), status(2, "running", worker)],
    catalog,
    defaultConfig.attempts,
  );
  expect(Array.map(stray.attempts, ({ n, outcome }) => ({ n, outcome }))).toEqual([
    { n: 1, outcome: "verified" },
  ]);
  // The stray start still reaches the task machine, which reports it as an illegal transition.
  expect(Array.length(stray.accepted)).toBe(3);
});

it("ignores every status event after landed, as the task machine does", () => {
  const worker = { model: "worker", reasoning: "high" };
  const landed = attemptsFor(
    [
      status(0, "running", worker),
      status(1, "landed"),
      status(2, "failed"),
      status(3, "running", worker),
      status(4, "done"),
    ],
    catalog,
    defaultConfig.attempts,
  );
  // Landing leaves the attempt open, as it did before; nothing after it closes or opens one.
  expect(Array.map(landed.attempts, ({ n, outcome }) => ({ n, outcome }))).toEqual([
    { n: 1, outcome: "open" },
  ]);
  // The ignored events still reach the task machine, which reports them as illegal transitions.
  expect(Array.length(landed.accepted)).toBe(5);
});

it("closes an ungated task's attempt where the task machine finishes it on blocked_on_human", () => {
  const worker = { model: "worker", reasoning: "high" };
  const events = [
    status(0, "running", worker),
    status(1, "blocked_on_human"),
    status(2, "failed"),
    status(3, "running", worker),
  ];
  // Without a gate, `finish` takes running to done, so the failure and the restart are ignored.
  expect(
    Array.map(attemptsFor(events, catalog, defaultConfig.attempts).attempts, ({ n, outcome }) => ({
      n,
      outcome,
    })),
  ).toEqual([{ n: 1, outcome: "verified" }]);
});

it.prop(
  "an attempt is open exactly while the task machine is running, and each transition out of running closes one",
  [
    Schema.Boolean,
    Schema.Array(
      Schema.Tuple([
        Schema.Literals(["pending", "running", "blocked_on_human", "failed", "done"]),
        Schema.Boolean,
      ]),
    ).check(Schema.isMaxLength(12)),
  ],
  ([gated, steps]) => {
    const config = Schema.decodeUnknownSync(Config)({ attempts: { maxAttempts: 100 } });
    const events = Array.map(steps, ([state, human], i) =>
      status(i, state, human ? { actor: "human:ann" } : {}),
    );
    const { attempts } = attemptsFor(events, catalog, config.attempts, undefined, gated);
    // The reference: the task machine itself, one event at a time.
    const machine = Array.reduce(
      events,
      { snapshot: initialTransition(taskMachine, { gated, task: { id: t1 } })[0], closed: 0 },
      (folded, event) =>
        Option.match(stepOf(folded.snapshot, event), {
          onNone: () => folded,
          onSome: (next) => ({
            snapshot: next,
            closed: folded.closed + (statusOf(folded.snapshot) === "running" ? 1 : 0),
          }),
        }),
    );
    expect(Option.exists(Array.last(attempts), (a) => a.outcome === "open")).toBe(
      statusOf(machine.snapshot) === "running",
    );
    expect(Array.length(Array.filter(attempts, (a) => a.outcome !== "open"))).toBe(machine.closed);
  },
);

it("records the concrete model ID the running event names, and none when it names none", () => {
  const { attempts } = attemptsFor(
    [
      status(0, "running", { model: "worker", modelId: "worker-v1", reasoning: "high" }),
      status(1, "failed"),
      status(2, "running", { model: "worker", reasoning: "high" }),
    ],
    catalog,
    defaultConfig.attempts,
    { id: t1, model: "worker", reasoning: "high" },
  );
  expect(Array.map(attempts, ({ model, modelId }) => ({ model, modelId }))).toEqual([
    { model: "worker", modelId: "worker-v1" },
    { model: "worker", modelId: null },
  ]);
});

it("prices an attempt's aggregate usage at base rates, since long-context rates apply per call", () => {
  const longContext = Schema.decodeUnknownSync(Catalog)({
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
            longContext: { above: 60, inputPerMTok: 10, cachedInputPerMTok: 5, outputPerMTok: 30 },
          },
        ],
      },
    ],
  });
  // 100 input tokens over the attempt: more than `above`, though no single call need have been.
  const { attempts } = attemptsFor(
    [
      status(0, "running", { model: "worker", reasoning: "high", route: "api" }),
      status(1, "done", { usage }),
    ],
    longContext,
    defaultConfig.attempts,
  );
  expect(Array.map(attempts, ({ cost, costSource }) => ({ cost, costSource }))).toEqual([
    { cost: 0.00018, costSource: "priced" },
  ]);
});

it("reaches a cost limit that the attempts' costs add up to exactly", () => {
  const config = Schema.decodeUnknownSync(Config)({
    attempts: { maxAttempts: 10, maxCostUsd: 0.9 },
  });
  // 0.7 + 0.1 + 0.1 is 0.8999999999999999 in floating point.
  const result = attemptsFor(
    Array.flatMap([0.7, 0.1, 0.1], (cost, i) => [
      status(i * 2, "running"),
      status(i * 2 + 1, "failed", { cost }),
    ]),
    catalog,
    config.attempts,
  );
  expect([result.terminal, taskCostOf(result).cost]).toEqual([true, 0.9]);
});
