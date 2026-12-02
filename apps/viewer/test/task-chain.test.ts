import { TaskId, TaskStatus } from "@prddd/contract";
import { indexOf } from "@prddd/core/relation-index";
import { expect, it } from "@effect/vitest";
import { TaskIdOrder } from "@prddd/core/stacks";
import { Array, HashSet, Number, Option, Order, Record, Result, Schema, String } from "effect";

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
  /** How far back its parent is; 0 for none. A parent is often not among the tasks it needs. */
  parentBack: Schema.Int.check(Schema.isBetween({ maximum: 6, minimum: 0 })),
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
 * Tasks `t1`, `t2`, ... each needing only tasks before it and built on a task before it, so the
 * plan has no cycle. A parent can be outside `dependsOn`, as one from `orderedAfter` is.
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
      parent:
        task.parentBack > 0 && index - task.parentBack >= 0
          ? id(index - task.parentBack + 1)
          : null,
      status: index < finished ? "done" : task.status,
    };
  });

/** The tasks `task` builds on directly: what it needs and its parent. */
const belowIn = (tasks: ReadonlyArray<PlanTask>, task: TaskId): ReadonlyArray<TaskId> =>
  Option.match(
    Array.findFirst(tasks, (each) => each.id === task),
    {
      onNone: () => [],
      onSome: (each) =>
        Array.appendAll(each.dependsOn, Option.toArray(Option.fromNullOr(each.parent))),
    },
  );

/** Every task reached from `task` by `step`, by a fixpoint over the whole plan. */
const closureIn = (
  tasks: ReadonlyArray<PlanTask>,
  task: TaskId,
  step: (from: TaskId) => ReadonlyArray<TaskId>,
): ReadonlyArray<TaskId> => {
  const grow = (reached: ReadonlyArray<TaskId>): ReadonlyArray<TaskId> => {
    const next = Array.dedupe(
      Array.appendAll(reached, Array.flatMap(Array.prepend(reached, task), step)),
    );
    return Array.length(next) === Array.length(reached) ? reached : grow(next);
  };
  return Array.sort(
    Array.filter(grow([]), (each) => each !== task),
    Order.String,
  );
};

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
  "below the focus is every task it builds on, by needs or parent, and above it every task built on it",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const { chain, focus } = chainOf(tasks, pick);
    const column = chainTasksOf(chain);
    const below = Array.take(column, chain.before);
    const above = Array.drop(column, chain.before + 1);
    expect(Array.get(column, chain.before)).toEqual(Option.some(focus));
    expect(Array.sort(below, Order.String)).toEqual(
      closureIn(tasks, focus, (task) => belowIn(tasks, task)),
    );
    expect(Array.sort(above, Order.String)).toEqual(
      closureIn(tasks, focus, (task) =>
        Array.filterMap(tasks, (each) =>
          Array.contains(belowIn(tasks, each.id), task) ? Result.succeed(each.id) : Result.failVoid,
        ),
      ),
    );
    expect(Array.length(Array.dedupe(column))).toBe(Array.length(column));
  },
);

it.prop(
  "every task in the column comes after every task in the column it needs or is built on",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const column = chainTasksOf(chainOf(tasks, pick).chain);
    const positions = Record.fromEntries(Array.map(column, (task, at) => [task, at] as const));
    Array.forEach(column, (task, at) =>
      Array.forEach(belowIn(tasks, task), (needed) =>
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

it.prop(
  "each row names the tasks in the column it builds on directly, and every run starts closed",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const { chain } = chainOf(tasks, pick);
    const column = chainTasksOf(chain);
    const rows = Array.flatMap(chain.rows, (row) =>
      ChainRow.match(row, { Run: ({ tasks: inRun }) => inRun, Task: ({ row: task }) => [task] }),
    );
    Array.forEach(rows, (row) =>
      expect(row.needs).toEqual(
        Array.sort(
          Array.dedupe(
            Array.filter(belowIn(tasks, row.id), (task) => Array.contains(column, task)),
          ),
          TaskIdOrder,
        ),
      ),
    );
    expect(Array.every(chain.rows, (row) => !ChainRow.guards.Run(row) || !row.isOpen)).toBe(true);
  },
);

it.prop(
  "the wires' key changes with what any row holds",
  [Plan, Pick, Finished],
  ([generated, pick, finished]) => {
    const tasks = planOf(generated, finished);
    const { chain } = chainOf(tasks, pick);
    const named = Array.filter(String.split(/[ ,+-]+/u)(chainKeyOf(chain)), String.isNonEmpty);
    expect(Array.sort(named, Order.String)).toEqual(Array.sort(chainTasksOf(chain), Order.String));
  },
);

it("a task built on a cycle comes after it, and the cycle stays whole", () => {
  const task = (n: number, needs: ReadonlyArray<number>): PlanTask => ({
    dependsOn: Array.map(needs, id),
    id: id(n),
    parent: null,
    status: "pending",
  });
  // t5 and t6 need each other; t2 needs t6, and t9 needs t2.
  const tasks = [task(2, [6]), task(5, [6]), task(6, [5]), task(9, [2])];
  const chain = Option.getOrThrow(taskChainIn(tasks, indexOf({ tasks }), id(9), {}));
  expect(chainTasksOf(chain)).toEqual([id(5), id(6), id(2), id(9)]);
});

it("a focus that names no task has no chain", () => {
  const tasks = planOf([{ back: [], parentBack: 0, status: "pending" }], 0);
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
