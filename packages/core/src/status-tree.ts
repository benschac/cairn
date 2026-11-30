import { type TaskStatus, type TaskId, type Trace } from "@prddd/contract";
import { Array, Option, Order, Record } from "effect";

export const statusCountsOf = (tasks: ReadonlyArray<{ readonly status: TaskStatus }>) => {
  const counts: Record<TaskStatus, number> = {
    pending: 0,
    running: 0,
    blocked_on_human: 0,
    failed: 0,
    done: 0,
    landed: 0,
  };
  return Array.reduce(tasks, counts, (result, task) => {
    result[task.status] += 1;
    return result;
  });
};

/** A task and every task below it through parent links. It stops at a task it does not know or one it has seen. */
const lineOf = (
  parents: Record.ReadonlyRecord<string, TaskId | null>,
  id: TaskId,
): ReadonlyArray<TaskId> =>
  Array.unfold({ next: Option.some(id), seen: Array.empty<TaskId>() }, ({ next, seen }) =>
    Option.filter(next, (at) => !Array.contains(seen, at)).pipe(
      Option.map(
        (at) =>
          [
            at,
            {
              next: Option.flatMap(Record.get(parents, at), (parent) => Option.fromNullOr(parent)),
              seen: Array.append(seen, at),
            },
          ] as const,
      ),
    ),
  );

export const stackRowsOf = <T extends { readonly id: TaskId; readonly parent: TaskId | null }>(
  tasks: ReadonlyArray<T>,
) => {
  const parents = Record.fromIterableWith(tasks, (task) => [task.id, task.parent] as const);
  const positions = Record.fromEntries(Array.map(tasks, (task, at) => [task.id, at] as const));
  const placed = Array.map(tasks, (task) => {
    const line = lineOf(parents, task.id);
    return {
      depth: Array.length(line) - 1,
      // Where each task from the root down to this one sits in the manifest: sorting by it lists a
      // task's children right after it, whatever order `stackOf` placed them in.
      path: Array.map(Array.reverse(line), (id) =>
        Option.getOrElse(Record.get(positions, id), () => -1),
      ),
      root: Option.getOrElse(Array.last(line), () => task.id),
      task,
    };
  });
  const stackOf = (root: TaskId) =>
    Array.sortWith(
      Array.filter(placed, (candidate) => candidate.root === root),
      (candidate: (typeof placed)[number]) => candidate.path,
      Order.Array(Order.Number),
    );
  return Array.flatMap(Array.dedupe(Array.map(placed, ({ root }) => root)), (root, at) =>
    Array.map(stackOf(root), ({ depth, task }) => ({ task, depth, stack: at + 1 })),
  );
};

export const statusTreeOf = (trace: Pick<Trace, "tasks">) =>
  Array.map(stackRowsOf(trace.tasks), (row) => ({ ...row, waitsOn: row.task.waitsOn }));
