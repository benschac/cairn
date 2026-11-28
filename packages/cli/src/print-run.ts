import { Array, DateTime, Match, Number, Option, Order, String, Struct } from "effect";

import type { CallEntry, RunEntry } from "./run-log.ts";

/**
 * The breakdown of a run, read from its entries (`spec.planning.telemetry.breakdown`): for each
 * step the calls it made, its wall time, the time its calls covered, and what was left, with the
 * tokens and cost they used. Steps nest (`index` and `judge` run inside the others), so a call
 * counts for the innermost step it began in, and the time of a nested step is its own row's, not
 * the outer step's local time.
 */

/** A sum of what a set of calls reported, and how many of them reported nothing for it. */
export interface Sum {
  readonly sum: number;
  readonly unknown: number;
}

/** One line of the breakdown: a step, the `waiting` row, or the `total`. */
export interface BreakdownRow {
  readonly name: string;
  readonly calls: number;
  /** Seconds: the step's own, summed over each time it ran. */
  readonly wall: number;
  /** Seconds covered by at least one of its calls, so concurrent calls are not counted twice. */
  readonly model: number;
  /** Seconds covered by none of its calls, no wait and no step nested in it. */
  readonly local: number;
  readonly uncached: Sum;
  readonly cacheRead: Sum;
  readonly cacheWrite: Sum;
  readonly output: Sum;
  /** The thinking within `output`, not counted in it a second time. */
  readonly reasoning: Sum;
  readonly cost: Sum;
}

/** A stretch of time, in milliseconds since the epoch. */
interface Span {
  readonly start: number;
  readonly end: number;
}

const spanOf = (startedAt: DateTime.Utc, seconds: number): Span => {
  const start = DateTime.toEpochMillis(startedAt);
  return { end: start + seconds * 1000, start };
};

/** The `Some` results of `f` over `items`. */
const choose = <A, B>(items: ReadonlyArray<A>, f: (item: A, index: number) => Option.Option<B>) =>
  Array.getSomes(Array.map(items, (item, index) => f(item, index)));

const lengthOfSpan = (span: Span) => span.end - span.start;

/** The milliseconds that at least one of `spans` covers. */
const coveredMs = (spans: ReadonlyArray<Span>) =>
  Array.reduce(
    Array.sort(
      spans,
      Order.mapInput(Order.Number, (span: Span) => span.start),
    ),
    { covered: 0, edge: -Infinity },
    ({ covered, edge }, span) => ({
      covered: covered + Number.max(0, span.end - Number.max(span.start, edge)),
      edge: Number.max(edge, span.end),
    }),
  ).covered;

/** The parts of `spans` that lie within `within`. */
const clipped = (spans: ReadonlyArray<Span>, within: Span) =>
  choose(spans, (span) => {
    const start = Number.max(span.start, within.start);
    const end = Number.min(span.end, within.end);
    return end > start ? Option.some({ end, start }) : Option.none();
  });

const contains = (outer: Span, inner: Span) => outer.start <= inner.start && inner.end <= outer.end;

const zero: Sum = { sum: 0, unknown: 0 };

const summed = (
  calls: ReadonlyArray<CallEntry>,
  pick: (call: CallEntry) => number | undefined,
): Sum =>
  Array.reduce(calls, zero, ({ sum, unknown }, call) =>
    Option.match(Option.fromUndefinedOr(pick(call)), {
      onNone: () => ({ sum, unknown: unknown + 1 }),
      onSome: (value) => ({ sum: sum + value, unknown }),
    }),
  );

const rowOf = (
  name: string,
  calls: ReadonlyArray<CallEntry>,
  seconds: { readonly wall: number; readonly model: number; readonly local: number },
): BreakdownRow => ({
  cacheRead: summed(calls, (call) => call.cacheRead),
  cacheWrite: summed(calls, (call) => call.cacheWrite),
  calls: Array.length(calls),
  cost: summed(calls, (call) => call.costUsd),
  local: seconds.local,
  model: seconds.model,
  name,
  output: summed(calls, (call) => call.output),
  reasoning: summed(calls, (call) => call.reasoning),
  uncached: summed(calls, (call) => call.uncached),
  wall: seconds.wall,
});

/** A run of one step: its name, when it ran, and what happened inside it. */
interface Instance {
  readonly name: string;
  readonly span: Span;
  readonly calls: ReadonlyArray<CallEntry>;
  readonly nested: ReadonlyArray<Span>;
}

/** A step as it was recorded: its span, and its place among the steps in the order they ended. */
interface Finished {
  readonly done: number;
  readonly span: Span;
}

/** The step that starts a call: the shortest of `among` that holds `span`'s start. */
const innermost = <S extends Finished>(span: Span, among: ReadonlyArray<S>) =>
  Array.head(
    Array.sort(
      Array.filter(among, (step) => step.span.start <= span.start && span.start < step.span.end),
      Order.combine(
        Order.mapInput(Order.Number, ({ span: found }: Finished) => lengthOfSpan(found)),
        // Of two equal spans the step that finished first is the inner one.
        Order.mapInput(Order.Number, ({ done }: Finished) => done),
      ),
    ),
  );

/**
 * The breakdown of a run: one row for each step in the order the steps began, then a `waiting` row
 * for the time the person took to answer, then a `total` of the whole run. Calls that began
 * outside every step are a row named `other`, placed before `waiting`.
 */
export const breakdownOf = (entries: ReadonlyArray<RunEntry>): ReadonlyArray<BreakdownRow> => {
  // A step is recorded when it ends, so the order of the entries is the order the steps finished in:
  // of two steps with the same span, the one that finished first is the inner one.
  const steps = Array.sort(
    Array.map(
      choose(entries, (entry) =>
        entry.kind === "step"
          ? Option.some({ name: entry.step, span: spanOf(entry.startedAt, entry.seconds) })
          : Option.none(),
      ),
      (step, done) => ({ done, name: step.name, span: step.span }),
    ),
    Order.combine(
      Order.mapInput(Order.Number, ({ span }: Finished) => span.start),
      Order.mapInput(Order.Number, ({ done }: Finished) => -done),
    ),
  );
  const calls = choose(entries, (entry) =>
    entry.kind === "call" ? Option.some(entry) : Option.none(),
  );
  const waits = choose(entries, (entry) =>
    entry.kind === "wait" ? Option.some(spanOf(entry.startedAt, entry.seconds)) : Option.none(),
  );
  // A step is inside the shortest other step that holds it; of two equal ones, the one that finished later holds the other.
  const parents = Array.map(steps, (step, index) =>
    Option.map(
      Array.head(
        Array.sort(
          Array.filter(
            Array.map(steps, (other, at) => ({ at, done: other.done, span: other.span })),
            ({ at, done, span }) =>
              at !== index &&
              contains(span, step.span) &&
              (lengthOfSpan(span) > lengthOfSpan(step.span) || done > step.done),
          ),
          Order.mapInput(Order.Number, ({ span }: { readonly span: Span }) => lengthOfSpan(span)),
        ),
      ),
      ({ at }) => at,
    ),
  );
  const placed = Array.map(calls, (call) => ({
    call,
    step: innermost(spanOf(call.startedAt, call.seconds), steps),
  }));
  const instances: ReadonlyArray<Instance> = Array.map(steps, (step, index) => ({
    calls: choose(placed, ({ call, step: found }) =>
      Option.isSome(found) && found.value === step ? Option.some(call) : Option.none(),
    ),
    name: step.name,
    nested: choose(steps, (other, at) =>
      Option.isSome(
        Option.filter(Option.flatten(Array.get(parents, at)), (parent) => parent === index),
      )
        ? Option.some(other.span)
        : Option.none(),
    ),
    span: step.span,
  }));
  const names = Array.dedupe(Array.map(instances, ({ name }) => name));
  const stepRows = Array.map(names, (name) => {
    const own = Array.filter(instances, (instance) => instance.name === name);
    const sums = Array.map(own, (instance) => {
      const callSpans = Array.map(instance.calls, (call) => spanOf(call.startedAt, call.seconds));
      const model = coveredMs(clipped(callSpans, instance.span)) / 1000;
      const busy =
        coveredMs(
          clipped(
            Array.appendAll(Array.appendAll(callSpans, waits), instance.nested),
            instance.span,
          ),
        ) / 1000;
      const wall = lengthOfSpan(instance.span) / 1000;
      return { local: Number.max(0, wall - busy), model: Number.min(model, wall), wall };
    });
    return rowOf(
      name,
      Array.flatMap(own, ({ calls: instanceCalls }) => instanceCalls),
      {
        local: Number.sumAll(Array.map(sums, Struct.get("local"))),
        model: Number.sumAll(Array.map(sums, Struct.get("model"))),
        wall: Number.sumAll(Array.map(sums, Struct.get("wall"))),
      },
    );
  });
  const outside = choose(placed, ({ call, step }) =>
    Option.isNone(step) ? Option.some(call) : Option.none(),
  );
  const otherSeconds =
    coveredMs(Array.map(outside, (call) => spanOf(call.startedAt, call.seconds))) / 1000;
  const outsideRow = Array.isReadonlyArrayNonEmpty(outside)
    ? [
        // Time covered by calls that no step holds: all of it is the calls' own.
        rowOf("other", outside, {
          local: 0,
          model: otherSeconds,
          wall: otherSeconds,
        }),
      ]
    : [];
  const total = Option.getOrElse(
    Array.findLast(entries, (entry) => entry.kind === "end").pipe(
      Option.map((entry) => (entry.kind === "end" ? entry.seconds : 0)),
    ),
    () => 0,
  );
  const callSpans = Array.map(calls, (call) => spanOf(call.startedAt, call.seconds));
  const waited = Number.sumAll(Array.map(waits, (span) => lengthOfSpan(span) / 1000));
  const waiting = rowOf("waiting", [], { local: 0, model: 0, wall: waited });
  const everything = rowOf("total", calls, {
    local: Number.max(0, total - coveredMs(Array.appendAll(callSpans, waits)) / 1000),
    model: Number.min(total, coveredMs(callSpans) / 1000),
    wall: total,
  });
  return Array.flatten([stepRows, outsideRow, [waiting, everything]]);
};

const seconds = (value: number) => `${Number.round(value, 1)}s`;

/** A sum as a table cell: `-` with no calls, `?` when none reported it, and `[known/calls]` after a partial one. */
const cell = (calls: number, { sum, unknown }: Sum, show: (value: number) => string) =>
  Match.value({ calls, known: calls - unknown }).pipe(
    Match.when({ calls: 0 }, () => "-"),
    Match.when({ known: 0 }, () => "?"),
    Match.orElse(({ known }) => (unknown > 0 ? `${show(sum)} [${known}/${calls}]` : show(sum))),
  );

const tokens = (calls: number, total: Sum) => cell(calls, total, (value) => `${value}`);

const dollars = (calls: number, total: Sum) =>
  cell(calls, total, (value) => `$${Number.round(value, 4)}`);

const COLUMNS = [
  "step",
  "calls",
  "wall",
  "model",
  "local",
  "uncached",
  "cache read",
  "cache write",
  "output",
  "thinking",
  "cost",
];

/**
 * The breakdown as a table, one line for each row. A sum that leaves out calls that did not report
 * the number says how many did, as `[n/m]`, and `?` is a column no call reported; a note under the
 * table says so.
 */
export const breakdownLines = (rows: ReadonlyArray<BreakdownRow>): ReadonlyArray<string> => {
  const cells = Array.map(rows, (row) => [
    row.name,
    `${row.calls}`,
    seconds(row.wall),
    seconds(row.model),
    seconds(row.local),
    tokens(row.calls, row.uncached),
    tokens(row.calls, row.cacheRead),
    tokens(row.calls, row.cacheWrite),
    tokens(row.calls, row.output),
    tokens(row.calls, row.reasoning),
    dollars(row.calls, row.cost),
  ]);
  const widths = Array.map(COLUMNS, (heading, at) =>
    Number.max(
      String.length(heading),
      Array.reduce(cells, 0, (widest, line) =>
        Number.max(widest, String.length(Option.getOrElse(Array.get(line, at), () => ""))),
      ),
    ),
  );
  const line = (values: ReadonlyArray<string>) =>
    String.trimEnd(
      Array.join(
        Array.map(values, (value, at) =>
          at === 0
            ? String.padEnd(Option.getOrElse(Array.get(widths, at), () => 0))(value)
            : String.padStart(Option.getOrElse(Array.get(widths, at), () => 0))(value),
        ),
        "  ",
      ),
    );
  const partial = Array.some(rows, (row) =>
    Array.some(
      [row.uncached, row.cacheRead, row.cacheWrite, row.output, row.reasoning, row.cost],
      ({ unknown }) => unknown > 0,
    ),
  );
  return Array.appendAll(
    Array.prepend(Array.map(cells, line), line(COLUMNS)),
    partial
      ? ["[n/m] n of m calls reported the number, so the sum is partial; ? means none did"]
      : [],
  );
};
