import { expect, it } from "@effect/vitest";
import { Array, DateTime, Option, Schema, String } from "effect";

import { breakdownLines, breakdownOf } from "../src/print-run.ts";
import type { BreakdownRow } from "../src/print-run.ts";
import { StepName } from "../src/run-log.ts";
import type { CallEntry, RunEntry } from "../src/run-log.ts";

/** Whole seconds from 0 to `maximum`: a layout of a run on a small clock, so overlaps are common. */
const upTo = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }));

const Span = Schema.Struct({ length: upTo(1, 40), start: upTo(0, 100) });

const Layout = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      costUsd: Schema.UndefinedOr(upTo(0, 9)),
      length: upTo(1, 30),
      output: Schema.UndefinedOr(upTo(0, 99)),
      start: upTo(0, 120),
    }),
  ),
  end: upTo(1, 250),
  steps: Schema.Array(Schema.Struct({ ...Span.fields, name: StepName })),
  waits: Schema.Array(Span),
});
type Layout = typeof Layout.Type;

const at = (second: number) => DateTime.makeUnsafe(second * 1000);

const entriesOf = (layout: Layout): ReadonlyArray<RunEntry> =>
  Array.flatten([
    Array.map(layout.steps, (found): RunEntry => step(found.name, found.start, found.length)),
    Array.map(layout.calls, (found, index): RunEntry =>
      call(index + 1, found.start, found.length, found.costUsd, found.output),
    ),
    Array.map(layout.waits, (wait): RunEntry => ({
      kind: "wait" as const,
      question: "Go on?",
      seconds: wait.length,
      startedAt: at(wait.start),
    })),
    [{ at: at(layout.end), kind: "end", outcome: "ok", seconds: layout.end } satisfies RunEntry],
  ]);

const rowNamed = (rows: ReadonlyArray<BreakdownRow>, name: string) =>
  Option.getOrThrow(Array.findFirst(rows, (row) => row.name === name));

const call = (
  seq: number,
  start: number,
  length: number,
  costUsd?: number,
  output?: number,
): CallEntry => ({
  output,
  attempt: 1,
  call: "index",
  costUsd,
  kind: "call",
  outcome: "ok",
  seconds: length,
  seq,
  startedAt: at(start),
});

const step = (name: typeof StepName.Type, start: number, length: number): RunEntry => ({
  kind: "step",
  seconds: length,
  startedAt: at(start),
  step: name,
});

it.prop(
  "a row's model and local time never exceed its wall time, and neither is negative",
  [Layout],
  ([layout]) => {
    const rows = breakdownOf(entriesOf(layout));
    Array.forEach(rows, (row) => {
      expect(row.model).toBeLessThanOrEqual(row.wall);
      expect(row.local).toBeLessThanOrEqual(row.wall);
      expect(row.model).toBeGreaterThanOrEqual(0);
      expect(row.local).toBeGreaterThanOrEqual(0);
    });
  },
);

it.prop(
  "every call is counted once, in a step's row or in other, and in the total",
  [Layout],
  ([layout]) => {
    const rows = breakdownOf(entriesOf(layout));
    const counted = Array.reduce(
      Array.filter(rows, (row) => row.name !== "waiting" && row.name !== "total"),
      0,
      (sum, row) => sum + row.calls,
    );
    expect(counted).toBe(Array.length(layout.calls));
    expect(rowNamed(rows, "total").calls).toBe(Array.length(layout.calls));
  },
);

it.prop(
  "a cost sum is partial exactly when one of its calls has no costUsd, in the total and across the rows",
  [Layout],
  ([layout]) => {
    const rows = breakdownOf(entriesOf(layout));
    const without = Array.length(
      Array.filter(layout.calls, ({ costUsd }) => costUsd === undefined),
    );
    expect(rowNamed(rows, "total").cost.unknown).toBe(without);
    const inRows = Array.reduce(
      Array.filter(rows, (row) => row.name !== "waiting" && row.name !== "total"),
      0,
      (sum, row) => sum + row.cost.unknown,
    );
    expect(inRows).toBe(without);
  },
);

it.prop(
  "the waiting row holds the waits, and no wait is model time of the total",
  [Layout],
  ([layout]) => {
    const rows = breakdownOf(entriesOf(layout));
    const waited = Array.reduce(layout.waits, 0, (sum, wait) => sum + wait.length);
    expect(rowNamed(rows, "waiting")).toMatchObject({ calls: 0, model: 0, wall: waited });
    expect(rowNamed(rows, "total").model).toBeLessThanOrEqual(rowNamed(rows, "total").wall);
  },
);

it("a wait inside a step is the waiting row's, and neither model nor local time of the step", () => {
  const rows = breakdownOf([
    step("spec", 0, 10),
    call(1, 0, 4),
    { kind: "wait", question: "Write it?", seconds: 5, startedAt: at(4) },
    { at: at(10), kind: "end", outcome: "ok", seconds: 10 },
  ]);
  expect(rowNamed(rows, "spec")).toMatchObject({ calls: 1, local: 1, model: 4, wall: 10 });
  expect(rowNamed(rows, "waiting").wall).toBe(5);
  expect(rowNamed(rows, "total")).toMatchObject({ local: 1, model: 4, wall: 10 });
});

it("concurrent calls cover their time once", () => {
  const rows = breakdownOf([
    step("index", 0, 10),
    call(1, 0, 6),
    call(2, 2, 6),
    { at: at(10), kind: "end", outcome: "ok", seconds: 10 },
  ]);
  expect(rowNamed(rows, "index")).toMatchObject({ calls: 2, local: 2, model: 8, wall: 10 });
});

it("a nested step has its own row, its calls are its own, and its time is not its parent's local time", () => {
  const rows = breakdownOf([
    step("index", 5, 5),
    step("spec", 0, 20),
    call(1, 6, 2),
    { at: at(20), kind: "end", outcome: "ok", seconds: 20 },
  ]);
  expect(Array.map(rows, (row) => row.name)).toEqual(["spec", "index", "waiting", "total"]);
  expect(rowNamed(rows, "index")).toMatchObject({ calls: 1, local: 3, model: 2, wall: 5 });
  expect(rowNamed(rows, "spec")).toMatchObject({ calls: 0, local: 15, model: 0, wall: 20 });
});

it("the table marks a partial cost and a column no call reported", () => {
  const lines = breakdownLines(
    breakdownOf([
      step("index", 0, 10),
      call(1, 0, 2, 0.5),
      call(2, 3, 2),
      { at: at(10), kind: "end", outcome: "ok", seconds: 10 },
    ]),
  );
  const index = Option.getOrElse(Array.findFirst(lines, String.startsWith("index")), () => "");
  expect(index).toContain("$0.5 [1/2]");
  expect(index).toContain("?");
  expect(Array.last(lines)).toEqual(
    Option.some("[n/m] n of m calls reported the number, so the sum is partial; ? means none did"),
  );
});

const withThinking = (seq: number, start: number, output: number, reasoning: number): RunEntry => ({
  ...call(seq, start, 2, 0.1, output),
  reasoning,
});

it("the thinking tokens are summed apart from output, and the table shows them", () => {
  const rows = breakdownOf([
    step("tasks", 0, 10),
    withThinking(1, 0, 10, 4),
    withThinking(2, 3, 20, 6),
    { at: at(10), kind: "end", outcome: "ok", seconds: 10 },
  ]);
  expect(rowNamed(rows, "tasks")).toMatchObject({
    output: { sum: 30, unknown: 0 },
    reasoning: { sum: 10, unknown: 0 },
  });
  const lines = breakdownLines(rows);
  expect(Array.some(lines, String.includes("thinking"))).toBe(true);
});

it("a nested step with the same span as its parent is read as the inner one, by the order they finished", () => {
  // `RunLog.step` records on exit, so the inner step's entry comes first.
  const rows = breakdownOf([
    step("index", 0, 10),
    step("spec", 0, 10),
    call(1, 0, 10),
    { at: at(10), kind: "end", outcome: "ok", seconds: 10 },
  ]);
  expect(Array.map(rows, (row) => row.name)).toEqual(["spec", "index", "waiting", "total"]);
  expect(rowNamed(rows, "index")).toMatchObject({ calls: 1, local: 0, model: 10 });
  expect(rowNamed(rows, "spec")).toMatchObject({ calls: 0, local: 0, model: 0 });
  expect(rowNamed(rows, "total")).toMatchObject({ local: 0, model: 10 });
});
