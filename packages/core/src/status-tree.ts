import { type TaskStatus, type TaskId, type TraceShared } from "@prddd/contract";
import { Array, Option, Record, Struct } from "effect";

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

/**
 * The tasks as `prd status` and a dry run print them: each stack by its first manifest member,
 * siblings in manifest order directly below their parent. Stacks are numbered 1, 2, ... in the
 * order they are displayed, which is not the plan diagram's number when roots are listed out of id order.
 */
export const stackRowsOf = <T extends StackTask>(tasks: ReadonlyArray<T>) => {
  const places = Record.fromEntries(
    Array.flatMap(stacksOf(tasks), (stack) =>
      Array.map(
        Record.toEntries(stack.cells),
        ([id, cell]) => [id, { root: stack.root, depth: cell.row - 1 }] as const,
      ),
    ),
  );
  // Placement is per id. Keep every manifest entry in a dry run, including repeated ids.
  const byId = Array.groupBy(tasks, (task): string => task.id);
  const ids = Array.dedupe(Array.map(tasks, (task) => task.id));
  const parents = Array.groupBy(ids, (id): string =>
    Option.getOrElse(
      Option.flatMap(Record.get(byId, id), (entries) =>
        Option.fromNullishOr(Array.headNonEmpty(entries).parent),
      ),
      () => "",
    ),
  );
  const rowsFrom = (
    id: TaskId,
    stack: number,
  ): ReadonlyArray<{ task: T; depth: number; stack: number }> =>
    Option.match(Option.all([Record.get(places, id), Record.get(byId, id)]), {
      onNone: () => [],
      onSome: ([place, entries]) =>
        Array.appendAll(
          Array.map(entries, (task) => ({ task, depth: place.depth, stack })),
          Array.flatMap(
            Option.getOrElse(Record.get(parents, id), () => []),
            (child) =>
              Option.exists(Record.get(places, child), (below) => below.depth === place.depth + 1)
                ? rowsFrom(child, stack)
                : [],
          ),
        ),
    });
  return Array.flatMap(
    Array.dedupe(
      Array.getSomes(
        Array.map(ids, (id) => Option.map(Record.get(places, id), (place) => place.root)),
      ),
    ),
    (root, at) => rowsFrom(root, at + 1),
  );
};

export const statusTreeOf = (trace: Pick<TraceShared, "tasks">) =>
  Array.map(stackRowsOf(trace.tasks), (row) => Struct.assign(row, { waitsOn: row.task.waitsOn }));
