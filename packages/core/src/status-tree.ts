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
  // Placement is per id. Keep every manifest entry in a dry run, including repeated ids.
  const byId = Array.groupBy(tasks, (task): string => task.id);
  const ids = Array.dedupe(Array.map(tasks, (task) => task.id));
  const parents = Array.groupBy(ids, (id): string =>
    Option.getOrElse(Option.fromNullishOr(byId[id]?.[0].parent), () => ""),
  );
  const rowsFrom = (id: TaskId): ReadonlyArray<{ task: T; depth: number; stack: number }> => {
    const place = places[id];
    const entries = byId[id];
    if (place === undefined || entries === undefined) return [];
    const children = Option.getOrElse(Record.get(parents, id), () => []);
    return Array.appendAll(
      Array.map(entries, (task) => ({ task, depth: place.depth, stack: place.stack })),
      Array.flatMap(children, (child) =>
        places[child]?.depth === place.depth + 1 ? rowsFrom(child) : [],
      ),
    );
  };
  return Array.flatMap(
    Array.dedupe(
      Array.getSomes(
        Array.map(ids, (id) => Option.map(Record.get(places, id), (place) => place.root)),
      ),
    ),
    rowsFrom,
  );
};

export const statusTreeOf = (trace: Pick<Trace, "tasks">) =>
  Array.map(stackRowsOf(trace.tasks), (row) => ({ ...row, waitsOn: row.task.waitsOn }));
