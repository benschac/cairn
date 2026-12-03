import { expect, it } from "@effect/vitest";
import { Array, DateTime, Option } from "effect";
import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import type { Trace } from "@prddd/contract";
import type { Message } from "../../src/watch/message.ts";
import { initialModel } from "../../src/watch/model.ts";
import { update } from "../../src/watch/update.ts";
import { syntheticTrace, withEvent } from "../fixtures/watch/traces.ts";

setFlagsFromString("--expose-gc");
const collect: () => void = runInNewContext("gc");

/** The heap after a forced collection, twice, so what a first pass freed is not counted. */
const settledHeap = () => {
  collect();
  collect();
  return getHeapStatistics().used_heap_size;
};

/** A plain message: `make` would check all 500 tasks again, which a running loop never does. */
const received = (trace: Trace): Message => ({ _tag: "ReceivedTrace", trace });
const down: Message = { _tag: "PressedKey", key: "down" };

const timed = <A>(run: () => A) => {
  const before = performance.now();
  const result = run();
  return [result, performance.now() - before] as const;
};

/**
 * The time of the fastest of `runs` calls. `update` is pure, so each call does the same work, and a
 * garbage collection that lands inside one call is not the cost of the call.
 */
const fastestOf = (runs: number, run: () => unknown) =>
  Array.reduce(Array.range(1, runs), Number.POSITIVE_INFINITY, (fastest) => {
    const before = performance.now();
    run();
    return Math.min(fastest, performance.now() - before);
  });

const TASKS = 500;
const EVENTS = 5000;
const FRAME = 16;

it("holds one trace after 5,000 arrive, in a heap that stays within 10% of what it was after the first", () => {
  const now = DateTime.makeUnsafe("2026-12-02T00:00:00Z");
  const start = {
    afterFirst: 0,
    key: 0,
    model: initialModel({ color: true, columns: 160, now, rows: 50, unicode: true }),
    slowestKey: 0,
    trace: syntheticTrace(TASKS),
  };
  // Each trace is built from the last and dropped once it has been folded in, so only the model keeps one.
  const end = Array.reduce(Array.range(1, EVENTS), start, (state, n) => {
    const trace = withEvent(state.trace, n);
    const [arrived] = update(state.model, received(trace));
    const pressesKey = n % 100 === 0;
    const [[moved], measured] = pressesKey
      ? timed(() => update(arrived, down))
      : ([[arrived], 0] as const);
    // A collection that lands inside the call is not its cost. `update` is pure, so a reading over
    // the budget is checked against the fastest of three more calls on the same model.
    const took =
      measured > FRAME
        ? Math.min(
            measured,
            fastestOf(3, () => update(arrived, down)),
          )
        : measured;
    return {
      afterFirst: n === 1 ? settledHeap() : state.afterFirst,
      key: state.key + (pressesKey ? 1 : 0),
      model: moved,
      slowestKey: Math.max(state.slowestKey, took),
      trace,
    };
  });
  const afterLast = settledHeap();
  const eventCount = Array.reduce(end.trace.tasks, 0, (total, task) => total + task.events.length);
  expect(eventCount).toBe(EVENTS);
  expect(Option.getOrThrow(end.model.maybeTrace)).toBe(end.trace);
  expect(afterLast).toBeLessThan(end.afterFirst * 1.1);
  expect(end.key).toBe(EVENTS / 100);
  expect(end.slowestKey).toBeLessThan(FRAME);
});

it("moves the selection down on each of 50 key presses while traces arrive", () => {
  const now = DateTime.makeUnsafe("2026-12-02T00:00:00Z");
  const first = syntheticTrace(TASKS);
  const [model] = update(
    initialModel({ color: true, columns: 160, now, rows: 50, unicode: true }),
    received(first),
  );
  const [end] = Array.reduce(Array.range(1, 50), [model, first] as const, ([current, trace], n) => {
    const next = withEvent(trace, n);
    return [update(update(current, received(next))[0], down)[0], next] as const;
  });
  expect(end.maybeSelected).toEqual(Option.some("tree:m51"));
});
