import { expect, it } from "@effect/vitest";
import { Array, Number, Option, Schema, Struct } from "effect";
import {
  Shares,
  taskUsageOf,
  type Allocation,
  type UsageCall,
  type UsageSession,
} from "../src/usage.ts";

const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }));
const CallBody = Schema.Struct({
  at: Schema.String,
  cachedInput: count,
  callKey: Schema.String,
  input: count,
  model: Schema.NullOr(Schema.String),
  output: count,
  reasoning: Schema.NullOr(Schema.String),
  reasoningTokens: count,
});
const Calls = Schema.Array(CallBody);

const session = (
  id: string,
  taskId: string | null,
  parentId: string | null = null,
): UsageSession => ({
  id,
  parentId,
  purpose: null,
  taskId,
});
const callsOf = (sessionId: string, bodies: typeof Calls.Type): ReadonlyArray<UsageCall> =>
  Array.map(bodies, (body, i) => Struct.assign(body, { callKey: `${i}`, sessionId }));
const sum = (calls: ReadonlyArray<UsageCall>, tokens: (call: UsageCall) => number | null) =>
  Number.sumAll(
    Array.map(calls, (call) => Option.getOrElse(Option.fromNullOr(tokens(call)), () => 0)),
  );
const allocation = (sessionId: string, taskId: string, share: number): Allocation => ({
  sessionId,
  share,
  taskId,
});

it.prop("importing a rollout twice leaves the task total unchanged", [Calls], ([bodies]) => {
  const once = callsOf("s_a", bodies);
  expect(taskUsageOf("t1", [session("s_a", "t1")], Array.appendAll(once, once), [])).toEqual(
    taskUsageOf("t1", [session("s_a", "t1")], once, []),
  );
});

it.prop("linking two commits to one session counts it once", [Calls], ([bodies]) => {
  const calls = callsOf("s_a", bodies);
  const linked = taskUsageOf("t1", [session("s_a", "t1"), session("s_a", "t1")], calls, []);
  expect(linked).toEqual(taskUsageOf("t1", [session("s_a", "t1")], calls, []));
  expect(linked.total.input).toBe(sum(calls, (call) => call.input));
});

it.prop(
  "a subagent contributes once, to its parent's task, however it is listed",
  [Calls, Calls],
  ([parentBodies, childBodies]) => {
    const parent = callsOf("s_a", parentBodies);
    const child = callsOf("s_b", childBodies);
    const calls = Array.appendAll(parent, child);
    const once = taskUsageOf("t1", [session("s_a", "t1"), session("s_b", "t1", "s_a")], calls, []);
    const repeated = taskUsageOf(
      "t1",
      [session("s_b", "t1", "s_a"), session("s_a", "t1"), session("s_b", "t1", "s_a")],
      Array.appendAll(calls, child),
      [],
    );
    expect(Array.length(once.sessions)).toBe(1);
    expect(once.total.input).toBe(sum(calls, (call) => call.input));
    expect(repeated.total).toEqual(once.total);
  },
);

it.prop(
  "a subagent counts toward its parent's task even when it names another",
  [Calls],
  ([bodies]) => {
    const calls = callsOf("s_b", bodies);
    const sessions = [session("s_a", "t1"), session("s_b", "t2", "s_a")];
    expect(taskUsageOf("t2", sessions, calls, []).total.calls).toBe(0);
    expect(taskUsageOf("t1", sessions, calls, []).total.input).toBe(
      sum(calls, (call) => call.input),
    );
  },
);

it.prop(
  "a shared session splits between its tasks without gaining or losing tokens",
  [Calls, Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99 }))],
  ([bodies, percent]) => {
    const calls = callsOf("s_a", bodies);
    const shares = [
      allocation("s_a", "t1", percent / 100),
      allocation("s_a", "t2", (100 - percent) / 100),
    ];
    const totals = Array.map(["t1", "t2"], (task) =>
      taskUsageOf(task, [session("s_a", "t1")], calls, shares),
    );
    expect(Number.sumAll(Array.map(totals, (total) => total.total.input))).toBeCloseTo(
      sum(calls, (call) => call.input),
      3,
    );
    expect(totals[0]?.sessions[0]?.share).toBe(percent / 100);
  },
);

const base: UsageCall = {
  at: "2026-11-05T02:06:20.754Z",
  cachedInput: 6912,
  callKey: "a:39301",
  input: 37894,
  model: "gpt-6.1-sol",
  output: 1407,
  reasoning: "high",
  reasoningTokens: 0,
  sessionId: "s_a",
};
const one: ReadonlyArray<UsageCall> = [base];

it("keeps only the allocated share and leaves the rest unassigned", () => {
  const sessions = [session("s_a", "t1")];
  const partial = [allocation("s_a", "t1", 0.3)];
  expect(taskUsageOf("t1", sessions, one, partial).total.input).toBeCloseTo(37894 * 0.3, 6);
  expect(taskUsageOf("t2", sessions, one, partial).sessions).toEqual([]);
});

it("gives a session with no allocation wholly to its task and one with no task to nothing", () => {
  expect(taskUsageOf("t1", [session("s_a", "t1")], one, []).total.input).toBe(37894);
  expect(taskUsageOf("t2", [session("s_a", "t1")], one, []).sessions).toEqual([]);
  expect(taskUsageOf("t1", [session("s_a", null)], one, []).sessions).toEqual([]);
  expect(
    taskUsageOf("t1", [session("s_a", null)], one, [allocation("s_a", "t1", 1)]).total.input,
  ).toBe(37894);
});

it("counts a task's review and conflict sessions beside its attempts", () => {
  const sessions = [
    Struct.assign(session("s_a", "t1"), { purpose: "attempt" as const }),
    Struct.assign(session("s_r", "t1"), { purpose: "review" as const }),
    Struct.assign(session("s_c", "t1"), { purpose: "conflict" as const }),
  ];
  const calls = Array.flatMap(["s_a", "s_r", "s_c"], (id) =>
    Array.map(one, (call) => Struct.assign(call, { sessionId: id })),
  );
  const usage = taskUsageOf("t1", sessions, calls, []);
  expect(Array.map(usage.sessions, ({ sessionId }) => sessionId)).toEqual(["s_a", "s_r", "s_c"]);
  expect(usage.total.input).toBe(37894 * 3);
});

it("ends a parent cycle and a missing parent at the last session found", () => {
  const cyclic = [session("s_a", "t1", "s_b"), session("s_b", "t1", "s_a")];
  const calls = Array.map(one, (call) => Struct.assign(call, { sessionId: "s_b" }));
  expect(taskUsageOf("t1", cyclic, calls, []).total.input).toBe(37894);
  expect(taskUsageOf("t1", [session("s_b", "t1", "s_gone")], calls, []).total.input).toBe(37894);
});

it("treats a call with unreported counts as zero tokens", () => {
  const unreported = [Struct.assign(base, { cachedInput: null, input: null })];
  const usage = taskUsageOf("t1", [session("s_a", "t1")], unreported, []);
  expect([usage.total.calls, usage.total.input, usage.total.output]).toEqual([1, 0, 1407]);
});

it("accepts shares in (0, 1] adding up to at most 1 and refuses the rest", () => {
  const decode = Schema.decodeUnknownOption(Shares);
  const accepts = (...shares: ReadonlyArray<number>) =>
    Option.isSome(decode(Array.map(shares, (share, i) => ({ share, taskId: `t${i + 1}` }))));
  expect(accepts(0.6, 0.4)).toBe(true);
  expect(accepts(0.1, 0.2, 0.7)).toBe(true);
  expect(accepts(1)).toBe(true);
  expect(accepts(0, 1)).toBe(false);
  expect(accepts(-0.1)).toBe(false);
  expect(accepts(1.2)).toBe(false);
  expect(accepts(0.6, 0.5)).toBe(false);
  expect(accepts(globalThis.Number.NaN)).toBe(false);
  expect(
    Option.isSome(
      decode([
        { share: 0.2, taskId: "t1" },
        { share: 0.2, taskId: "t1" },
      ]),
    ),
  ).toBe(false);
});
