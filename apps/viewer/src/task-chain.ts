import { TaskId, type Trace, type TraceTask } from "@prddd/contract";
import type { RelationIndex } from "@prddd/core/relation-index";
import { TaskIdOrder } from "@prddd/core/stacks";
import { UiSchema } from "@effect/ui";
import { Array, HashSet, Number, Option, Record, Schema } from "effect";

import { relationsOf } from "./reader.ts";

/** Where a row sits against the focus: below it, the focus itself, or above it. */
export const Side = Schema.Literals(["needs", "focus", "neededBy"]);
export type Side = typeof Side.Type;

/** One task in the column, with the tasks in the column it builds on directly: needs, or its parent. */
export const TaskRow = Schema.Struct({
  id: TaskId,
  needs: Schema.Array(TaskId),
  side: Side,
});
export type TaskRow = typeof TaskRow.Type;

/**
 * A row of the column: a task, or a run of finished tasks keyed by its first. Spec gap: the spec
 * gives a Run its task IDs; it holds their rows, so an open run draws each with what it needs.
 */
export const ChainRow = UiSchema.TaggedEnum({
  Task: { row: TaskRow },
  Run: {
    first: TaskId,
    isOpen: Schema.Boolean,
    side: Side,
    tasks: Schema.NonEmptyArray(TaskRow),
  },
});
export type ChainRow = typeof ChainRow.Type;

/** One task's chain: what it needs, the task and what needs it, in build order. */
export interface TaskChain {
  readonly focus: TaskId;
  /** The tasks the focus needs, directly or not. */
  readonly before: number;
  /** The tasks that need the focus, directly or not. */
  readonly after: number;
  /** The done or landed tasks in the column, the focus with them. */
  readonly done: number;
  /** In build order: the first task needed first. */
  readonly rows: ReadonlyArray<ChainRow>;
}

/** What the column reads of a task. */
export type ChainTask = Pick<TraceTask, "id" | "status">;

/** What the column asks the relation index. */
export type ChainRelations = Pick<RelationIndex, "into" | "out">;

const isFinished = (task: ChainTask): boolean => task.status === "done" || task.status === "landed";

/** The least number of finished tasks next to each other that fold into a run. */
const RUN_LENGTH = 2;

/** The tasks `id` builds on directly: those it needs and its parent. */
const belowOf =
  (relations: ChainRelations) =>
  (id: TaskId): ReadonlyArray<TaskId> =>
    Array.dedupe(
      Array.map(
        Array.appendAll(relations.out(id, "needs"), relations.out(id, "builtOn")),
        ({ to }) => TaskId.make(to.id),
      ),
    );

/** The tasks that build on `id` directly: those that need it and its children. */
const aboveOf = (relations: ChainRelations, id: TaskId): ReadonlyArray<TaskId> =>
  Array.dedupe(
    Array.map(
      Array.appendAll(relations.into(id, "needs"), relations.into(id, "builtOn")),
      ({ from }) => TaskId.make(from.id),
    ),
  );

/** Every task reached from `start` by `next`, one step or more, without `start`. */
const reachedFrom = (
  start: TaskId,
  next: (id: TaskId) => ReadonlyArray<TaskId>,
): HashSet.HashSet<TaskId> => {
  const walk = (
    seen: HashSet.HashSet<TaskId>,
    frontier: ReadonlyArray<TaskId>,
  ): HashSet.HashSet<TaskId> => {
    const fresh = Array.dedupe(
      Array.filter(Array.flatMap(frontier, next), (id) => id !== start && !HashSet.has(seen, id)),
    );
    return Array.isReadonlyArrayEmpty(fresh)
      ? seen
      : walk(HashSet.union(seen, HashSet.fromIterable(fresh)), fresh);
  };
  return walk(HashSet.empty(), [start]);
};

/**
 * `ids` in build order: each after every task in `ids` it builds on, ties in `TaskIdOrder`. Where a
 * cycle leaves none ready, the first task on a cycle is placed, so a task built on the cycle still
 * comes after it.
 */
const inBuildOrder = (
  ids: HashSet.HashSet<TaskId>,
  below: (id: TaskId) => ReadonlyArray<TaskId>,
): ReadonlyArray<TaskId> => {
  const isOnCycle = (id: TaskId) =>
    Array.some(below(id), (next) => next === id || HashSet.has(reachedFrom(next, below), id));
  const place = (
    placed: ReadonlyArray<TaskId>,
    left: ReadonlyArray<TaskId>,
  ): ReadonlyArray<TaskId> => {
    const isPlaced = (id: TaskId) => !HashSet.has(ids, id) || !Array.contains(left, id);
    const isReady = (id: TaskId) => Array.every(below(id), isPlaced);
    return Array.match(left, {
      onEmpty: () => placed,
      onNonEmpty: (some) => {
        // A cycle leaves no task ready: the first task on a cycle goes, so a task built on the cycle
        // still comes after it.
        const ready = Array.match(Array.filter(some, isReady), {
          onEmpty: () => [
            Option.getOrElse(Array.findFirst(some, isOnCycle), () => Array.headNonEmpty(some)),
          ],
          onNonEmpty: (each) => each,
        });
        return place(
          Array.appendAll(placed, ready),
          Array.filter(some, (id) => !Array.contains(ready, id)),
        );
      },
    });
  };
  return place([], Array.sort(Array.fromIterable(ids), TaskIdOrder));
};

/**
 * The chain of `focus` over `tasks`, with the runs `opened` names open; none when `focus` names no
 * task. Below the focus is every task it builds on, through `dependsOn` or a parent, directly or
 * not; above it every task that builds on it. Each side is in build order. Finished tasks next to
 * each other on one side of the focus fold into a run; the focus never does.
 */
export const taskChainIn = (
  tasks: ReadonlyArray<ChainTask>,
  relations: ChainRelations,
  focus: TaskId,
  opened: Record.ReadonlyRecord<string, boolean>,
): Option.Option<TaskChain> =>
  Option.map(
    Array.findFirst(tasks, (task) => task.id === focus),
    () => {
      const finished = HashSet.fromIterable<string>(
        Array.map(Array.filter(tasks, isFinished), (task) => task.id),
      );
      const below = belowOf(relations);
      const needed = reachedFrom(focus, below);
      // A task on both sides is in a cycle with the focus; it stays below.
      const needing = HashSet.difference(
        reachedFrom(focus, (id) => aboveOf(relations, id)),
        needed,
      );
      const before = inBuildOrder(needed, below);
      const after = inBuildOrder(needing, below);
      const column = Array.flatten([before, [focus], after]);
      const inColumn = HashSet.fromIterable<string>(column);
      const rowOf = (id: TaskId, side: Side): TaskRow => ({
        id,
        needs: Array.sort(
          Array.dedupe(Array.filter(below(id), (task) => HashSet.has(inColumn, task))),
          TaskIdOrder,
        ),
        side,
      });
      const sideOf = (ids: ReadonlyArray<TaskId>, side: Side): ReadonlyArray<ChainRow> =>
        Array.match(ids, {
          onEmpty: () => [],
          onNonEmpty: (some) =>
            Array.flatMap(
              Array.groupWith(
                some,
                (left, right) => HashSet.has(finished, left) === HashSet.has(finished, right),
              ),
              (group): ReadonlyArray<ChainRow> => {
                const rows = Array.map(group, (id) => rowOf(id, side));
                const first = Array.headNonEmpty(group);
                return HashSet.has(finished, first) && Array.length(group) >= RUN_LENGTH
                  ? [
                      ChainRow.Run({
                        first,
                        isOpen: Option.getOrElse(Record.get(opened, first), () => false),
                        side,
                        tasks: rows,
                      }),
                    ]
                  : Array.map(rows, (row) => ChainRow.Task({ row }));
              },
            ),
        });
      return {
        after: Array.length(after),
        before: Array.length(before),
        done: Array.length(Array.filter(column, (id) => HashSet.has(finished, id))),
        focus,
        rows: Array.flatten([
          sideOf(before, "needs"),
          [ChainRow.Task({ row: rowOf(focus, "focus") })],
          sideOf(after, "neededBy"),
        ]),
      };
    },
  );

/** The chain of `focus` in `trace`, from the trace's relation index. */
export const taskChainOf = (
  trace: Trace,
  focus: TaskId,
  opened: Record.ReadonlyRecord<string, boolean>,
): Option.Option<TaskChain> => taskChainIn(trace.tasks, relationsOf(trace), focus, opened);

/** Every task in the column, in its order. */
export const chainTasksOf = (chain: TaskChain): ReadonlyArray<TaskId> =>
  Array.flatMap(chain.rows, (row) =>
    ChainRow.match(row, {
      Run: ({ tasks }) => Array.map(tasks, (task) => task.id),
      Task: ({ row: task }) => [task.id],
    }),
  );

/** `t35–t141 · 39 done`: a run's first and last IDs and its count. */
export const runLabelOf = (tasks: Array.NonEmptyReadonlyArray<TaskRow>): string =>
  `${Array.headNonEmpty(tasks).id}–${Array.lastNonEmpty(tasks).id} · ${Array.length(tasks)} done`;

/**
 * Where a spec card's curve to a task ends while the column shows: the closed run that holds it,
 * or its own row; none for a task not in the column, whose curve is not drawn.
 */
export const chainEndKeyOf =
  (chain: TaskChain) =>
  (id: TaskId): Option.Option<string> =>
    Array.findFirst(chain.rows, (row) =>
      ChainRow.match(row, {
        Run: ({ first, isOpen, tasks }) =>
          Array.some(tasks, (task) => task.id === id)
            ? Option.some(isOpen ? `task:${id}` : `run:${first}`)
            : Option.none(),
        Task: ({ row: task }) => (task.id === id ? Option.some(`task:${id}`) : Option.none()),
      }),
    );

/**
 * What the column draws, as one string: each task, and each run's tasks after `+` when it is open
 * and `-` when it is closed. Opening a run, or a refresh that changes what a run holds, moves the
 * rows without resizing a pane, so the wires are measured again when this changes.
 */
export const chainKeyOf = (chain: TaskChain): string =>
  Array.join(
    Array.map(chain.rows, (row) =>
      ChainRow.match(row, {
        Run: ({ isOpen, tasks }) =>
          `${isOpen ? "+" : "-"}${Array.join(
            Array.map(tasks, (task) => task.id),
            ",",
          )}`,
        Task: ({ row: task }) => task.id,
      }),
    ),
    " ",
  );

/** The closed runs, each as the tasks behind its `run:<first>` key. */
export const closedRunsOf = (
  chain: TaskChain,
): ReadonlyArray<{
  readonly root: TaskId;
  readonly tasks: Array.NonEmptyReadonlyArray<TaskId>;
}> =>
  Array.flatMap(chain.rows, (row) =>
    ChainRow.guards.Run(row) && !row.isOpen
      ? [{ root: row.first, tasks: Array.map(row.tasks, (task) => task.id) }]
      : [],
  );

/** `42 before · 5 after · 44 of 48 done`. */
export const chainCountsOf = (chain: TaskChain): string =>
  `${chain.before} before · ${chain.after} after · ${chain.done} of ${Number.sumAll([chain.before, chain.after, 1])} done`;
