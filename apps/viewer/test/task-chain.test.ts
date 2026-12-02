import { TaskId, TaskStatus } from "@prddd/contract";
import { indexOf } from "@prddd/core/relation-index";
import { expect, it } from "@effect/vitest";
import { Array, HashSet, Number, Option, Record, Result, Schema } from "effect";

import {
  ChainRow,
  chainKeyOf,
  chainTasksOf,
  closedRunsOf,
  taskChainIn,
  type ChainTask,
} from "../src/task-chain.ts";
import { isKeyInChain } from "../src/wires.ts";

const id = (n: number): TaskId => TaskId.make(`t${n}`);

/** A generated task: its status and the earlier tasks it needs, by how far back each is. */
const Generated = Schema.Struct({
  status: TaskStatus,
  back: Schema.Array(Schema.Int.check(Schema.isBetween({ maximum: 6, minimum: 1 }))).check(
    Schema.isMaxLength(3),
  ),
});
const Plan = Schema.Array(Generated).check(Schema.isMinLength(1), Schema.isMaxLength(14));
const Pick = Schema.Int.check(Schema.isBetween({ maximum: 13, minimum: 0 }));
/** How many of the first tasks are done, so that runs are common. */
const Finished = Schema.Int.check(Schema.isBetween({ maximum: 14, minimum: 0 }));

interface PlanTask extends ChainTask {
  readonly dependsOn: ReadonlyArray<TaskId>;
  readonly parent: TaskId | null;
}

/**
 * Tasks `t1`, `t2`, ... each needing only tasks before it, so the plan has no cycle. The nearest
 * task it needs is its parent, as a planned task's parent is one of its dependencies.
 */
const planOf = (generated: typeof Plan.Type, finished: number): ReadonlyArray<PlanTask> =>
  Array.map(generated, (task, index) => {
    const dependsOn = Array.dedupe(
      Array.filterMap(task.back, (back) =>
        index - back >= 0 ? Result.succeed(id(index - back + 1)) : Result.failVoid,
      ),
    );
    return {
      dependsOn,
      id: id(index + 1),
      parent: Option.getOrNull(Array.last(dependsOn)),
      status: index < finished ? "done" : task.status,
    };
  });

const chainOf = (tasks: ReadonlyArray<PlanTask>, pick: number, opened = {}) => {
  const focus = id((pick % Array.length(tasks)) + 1);
  const relations = indexOf({ tasks });
  return {
    chain: Option.getOrThrow(taskChainIn(tasks, relations, focus, opened)),
    focus,
    relations,
  };
};

/** The side of the focus a row sits on. */
const sideOf = (row: ChainRow) => (ChainRow.guards.Run(row) ? row.side : row.row.side);

const isFinished = (tasks: ReadonlyArray<PlanTask>, task: TaskId): boolean =>
  Array.some(
    tasks,
    (each) => each.id === task && (each.status === "done" || each.status === "landed"),
  );

it.prop(
  "the column is what the focus needs, the focus and what needs it, each once and in that order",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const { chain, focus, relations } = chainOf(tasks, pick);
    const column = chainTasksOf(chain);
    expect(column).toEqual(
      Array.flatten([relations.needsAll(focus), [focus], relations.neededByAll(focus)]),
    );
    expect(Array.length(Array.dedupe(column))).toBe(Array.length(column));
  },
);

it.prop(
  "every task in the column comes after every task in the column that it needs",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const column = chainTasksOf(chainOf(tasks, pick).chain);
    const positions = Record.fromEntries(Array.map(column, (task, at) => [task, at] as const));
    Array.forEach(column, (task, at) =>
      Array.forEach(
        Option.getOrThrow(Array.findFirst(tasks, (each) => each.id === task)).dependsOn,
        (needed) =>
          Option.match(Record.get(positions, needed), {
            onNone: () => undefined,
            onSome: (before) => expect(before).toBeLessThan(at),
          }),
      ),
    );
  },
);

it.prop(
  "runs hold two or more finished tasks and never the focus, and no finished task is left beside one",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const { chain, focus } = chainOf(tasks, pick);
    const isFinishedRow = (row: ChainRow): boolean =>
      ChainRow.match(row, {
        Run: () => true,
        Task: ({ row: task }) => isFinished(tasks, task.id),
      });
    Array.forEach(chain.rows, (row) =>
      ChainRow.match(row, {
        Run: (run) => {
          expect(Array.length(run.tasks)).toBeGreaterThanOrEqual(2);
          expect(Array.every(run.tasks, (task) => isFinished(tasks, task.id))).toBe(true);
          expect(Array.some(run.tasks, (task) => task.id === focus)).toBe(false);
          expect(run.side).not.toBe("focus");
        },
        Task: () => undefined,
      }),
    );
    Array.forEach(Array.zip(chain.rows, Array.drop(chain.rows, 1)), ([below, above]) => {
      // A run never sits beside a finished task or another run on its side, and two finished tasks
      // side by side would have folded into one.
      expect(
        sideOf(below) === sideOf(above) &&
          sideOf(below) !== "focus" &&
          isFinishedRow(below) &&
          isFinishedRow(above),
      ).toBe(false);
    });
  },
);

it.prop(
  "the counts add up to the column, and an opened run is open",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const { chain } = chainOf(tasks, pick);
    const column = chainTasksOf(chain);
    expect(Number.sumAll([chain.before, chain.after, 1])).toBe(Array.length(column));
    expect(chain.done).toBe(Array.length(Array.filter(column, (task) => isFinished(tasks, task))));
    const firsts = Array.filterMap(chain.rows, (row) =>
      ChainRow.guards.Run(row) ? Result.succeed(row.first) : Result.failVoid,
    );
    const reopened = chainOf(
      tasks,
      pick,
      Record.fromEntries(Array.map(firsts, (first) => [first, true] as const)),
    ).chain;
    expect(Array.every(reopened.rows, (row) => !ChainRow.guards.Run(row) || row.isOpen)).toBe(true);
    // Opening a run moves the rows, so what the wires are measured against changes with it.
    expect(chainKeyOf(reopened) === chainKeyOf(chain)).toBe(Array.isReadonlyArrayEmpty(firsts));
  },
);

it("a focus that names no task has no chain", () => {
  const tasks = planOf([{ back: [], status: "pending" }], 0);
  expect(Option.isNone(taskChainIn(tasks, indexOf({ tasks }), id(99), {}))).toBe(true);
});

it.prop(
  "a curve's end on a closed run is in a hovered chain exactly when the chain holds one of its tasks",
  [Plan, Pick, Finished, Pick],
  ([generated, pick, finished, hovered]) => {
    const tasks = planOf(generated, finished);
    const { chain } = chainOf(tasks, pick);
    const lit = id((hovered % Array.length(tasks)) + 1);
    const hover = {
      prd: HashSet.empty<string>(),
      spec: HashSet.empty<string>(),
      tasks: HashSet.fromIterable<string>([lit]),
    };
    Array.forEach(closedRunsOf(chain), (run) =>
      expect(isKeyInChain(hover, `run:${run.root}`, closedRunsOf(chain))).toBe(
        Array.contains(run.tasks, lit),
      ),
    );
  },
);
