import { type TaskStatus, type TaskId, type Trace } from "@prddd/contract";
import { Array, Option, Record } from "effect";

import { stacksOf, type StackTask } from "./stacks.ts";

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

/** Stack identity comes from the plan diagram. Display stacks by their first manifest member,
 * and place siblings in manifest order directly below their parent. */
export const stackRowsOf = <T extends StackTask>(tasks: ReadonlyArray<T>) => {
  const stacks = stacksOf(tasks);
  const places = Record.fromEntries(
    Array.flatMap(stacks, (stack) =>
      Array.map(
        Record.toEntries(stack.cells),
        ([id, cell]) =>
          [id, { stack: stack.number, root: stack.root, depth: cell.row - 1 }] as const,
      ),
    ),
  );
  const byId = Record.fromIterableBy(tasks, (task) => task.id);
  const parents = Array.groupBy(tasks, (task): string =>
    Option.getOrElse(Option.fromNullOr(task.parent), () => ""),
  );
  const rowsFrom = (id: TaskId): ReadonlyArray<{ task: T; depth: number; stack: number }> => {
    const place = places[id];
    const task = byId[id];
    if (place === undefined || task === undefined) return [];
    const children = Option.getOrElse(Record.get(parents, id), () => []);
    return Array.prepend(
      Array.flatMap(children, (child) =>
        places[child.id]?.depth === place.depth + 1 ? rowsFrom(child.id) : [],
      ),
      { task, depth: place.depth, stack: place.stack },
    );
  };
  return Array.flatMap(
    Array.dedupe(
      Array.getSomes(
        Array.map(tasks, (task) => Option.map(Record.get(places, task.id), (place) => place.root)),
      ),
    ),
    rowsFrom,
  );
};

export const statusTreeOf = (trace: Pick<Trace, "tasks">) =>
  Array.map(stackRowsOf(trace.tasks), (row) => ({ ...row, waitsOn: row.task.waitsOn }));
