import type { TaskId, Trace } from "@prddd/contract";
import { Array, HashSet, Option, Record, pipe } from "effect";

import type { RelationIndex } from "./relation-index.ts";
import { TaskIdOrder, stacksOf } from "./stacks.ts";

/** What `briefTasksOf` reads of the index. */
export type BriefIndex = Pick<RelationIndex, "buildOrder" | "out">;

/** The tasks a brief covers, and the named IDs the manifest does not have. */
export interface BriefTasks {
  /** In build order: every task comes after the tasks it needs. */
  readonly tasks: ReadonlyArray<TaskId>;
  /** In the order named, each once. */
  readonly unknown: ReadonlyArray<TaskId>;
}

/**
 * Chooses the tasks `prd brief` covers (see `spec.cli.prd-brief`). A single ID of a task whose
 * `parent` is `null` means its whole stack, as `stacksOf` gives it; any other ID, or several,
 * means exactly those tasks. Landed tasks are left out. The rest are in `index.buildOrder`
 * restricted to them, ties in `TaskIdOrder`; a task in a cycle of needs, which `buildOrder`
 * leaves out, is kept after the others in `TaskIdOrder`, so a named task is never dropped.
 * An ID the manifest does not have is returned in `unknown`, and nothing else is.
 */
export const briefTasksOf = (
  trace: Pick<Trace, "tasks">,
  index: BriefIndex,
  ids: ReadonlyArray<TaskId>,
): BriefTasks => {
  const named = Array.dedupe(ids);
  const known = HashSet.fromIterable(Array.map(trace.tasks, ({ id }) => id));
  const stackOf = (root: TaskId): ReadonlyArray<TaskId> =>
    pipe(
      stacksOf(trace.tasks, index),
      Array.findFirst((stack) => stack.root === root),
      Option.match({
        onNone: () => [root],
        onSome: (stack) =>
          Array.filter(
            Array.map(trace.tasks, ({ id }) => id),
            (id) => Record.has(stack.cells, id),
          ),
      }),
    );
  const isRoot = (id: TaskId): boolean =>
    Array.some(trace.tasks, (task) => task.id === id && task.parent === null);
  const wanted = Array.matchLeft(named, {
    onEmpty: () => named,
    onNonEmpty: (only, rest) =>
      Array.isReadonlyArrayEmpty(rest) && isRoot(only) ? stackOf(only) : named,
  });
  const landed = HashSet.fromIterable(
    Array.map(
      Array.filter(trace.tasks, ({ status }) => status === "landed"),
      ({ id }) => id,
    ),
  );
  const chosen = Array.dedupe(
    Array.filter(wanted, (id) => HashSet.has(known, id) && !HashSet.has(landed, id)),
  );
  const ordered = index.buildOrder(chosen);
  return {
    tasks: Array.appendAll(ordered, Array.sort(Array.difference(chosen, ordered), TaskIdOrder)),
    unknown: Array.filter(named, (id) => !HashSet.has(known, id)),
  };
};
