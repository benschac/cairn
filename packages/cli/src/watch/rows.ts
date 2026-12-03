import type { TraceTask, Trace } from "@prddd/contract";
import { statusTreeOf } from "@prddd/core/status-tree";
import { Array, Equivalence, MutableRef, Option, Record, String, Struct } from "effect";

import type { Filter, RowKey } from "./model.ts";

/** One row of the left pane. */
export interface Row {
  readonly depth: number;
  /** The last of its siblings in the tree, which draws `└─`. */
  readonly isLast: boolean;
  /** In the "Waiting on a human" block, not in the stacks. */
  readonly isWaiting: boolean;
  readonly key: RowKey;
  readonly task: TraceTask;
}

export const keyOf = (isWaiting: boolean, task: Pick<TraceTask, "id">): RowKey =>
  isWaiting ? `waiting:${task.id}` : `tree:${task.id}`;

/** Whether a task passes the filter: its text in the ID, title or a section ID, and its status. */
export const isShown = (filter: Filter, task: TraceTask): boolean => {
  const needle = String.toLowerCase(filter.text);
  return (
    Option.match(filter.maybeStatus, {
      onNone: () => true,
      onSome: (status) => task.status === status,
    }) &&
    (String.isEmpty(needle) ||
      Array.some(
        Array.appendAll(
          [task.id, task.title],
          Array.appendAll(task.prdSections, task.specSections),
        ),
        (text) => String.includes(needle)(String.toLowerCase(text)),
      ))
  );
};

/** What the tree's shape reads from a task: `stacksOf` takes no other field. */
const shapeOf = (task: TraceTask) => ({
  dependsOn: task.dependsOn,
  id: task.id,
  parent: task.parent,
  specSections: task.specSections,
});
type Shape = ReturnType<typeof shapeOf>;

const sameShapes = Array.makeEquivalence(
  Struct.makeEquivalence({
    dependsOn: Array.makeEquivalence(Equivalence.strictEqual<string>()),
    id: Equivalence.strictEqual<string>(),
    parent: Equivalence.strictEqual<string | null>(),
    specSections: Array.makeEquivalence(Equivalence.strictEqual<string>()),
  }),
);

interface Placed {
  readonly depth: number;
  readonly id: TraceTask["id"];
  readonly isLast: boolean;
}

/**
 * The last tree built, with the shapes of the tasks it was built from. `statusTreeOf` takes tens of
 * milliseconds on a plan of hundreds of tasks, and a trace arrives often with every shape the same:
 * only statuses and events change. The cache is keyed by its input, so it can only be reused, not stale.
 */
const lastTree = MutableRef.make<
  Option.Option<{ shapes: ReadonlyArray<Shape>; tree: ReadonlyArray<Placed> }>
>(Option.none());

const placedOf = (trace: Trace): ReadonlyArray<Placed> => {
  const shapes = Array.map(trace.tasks, shapeOf);
  const cached = Option.filter(MutableRef.get(lastTree), (last) => sameShapes(last.shapes, shapes));
  return Option.match(cached, {
    onSome: (last) => last.tree,
    onNone: () => {
      const rows = Array.map(statusTreeOf(trace), ({ depth, task }) => ({ depth, id: task.id }));
      const tree = Array.map(rows, ({ depth, id }, at): Placed => ({
        depth,
        id,
        isLast: Option.match(
          Array.findFirst(Array.drop(rows, at + 1), (next) => next.depth <= depth),
          { onNone: () => true, onSome: (next) => next.depth < depth },
        ),
      }));
      MutableRef.set(lastTree, Option.some({ shapes, tree }));
      return tree;
    },
  });
};

/** The tasks in `prd status` order, each with its depth and whether it ends its siblings. */
const treeOf = (trace: Trace) => {
  const byId = Record.fromIterableBy(trace.tasks, (task) => task.id);
  return Array.getSomes(
    Array.map(placedOf(trace), ({ depth, id, isLast }) =>
      Option.map(Record.get(byId, id), (task) => ({ depth, isLast, task })),
    ),
  );
};

/**
 * The rows of the left pane, in order: every `blocked_on_human` task, then the stacks as a tree.
 * Counts, tree order and statuses come from the trace; this only filters and keys them.
 */
export const rowsOf = (trace: Trace, filter: Filter): ReadonlyArray<Row> => {
  const shown = Array.filter(treeOf(trace), ({ task }) => isShown(filter, task));
  return Array.appendAll(
    Array.map(
      Array.filter(shown, ({ task }) => task.status === "blocked_on_human"),
      ({ task }): Row => ({
        depth: 0,
        isLast: true,
        isWaiting: true,
        key: keyOf(true, task),
        task,
      }),
    ),
    Array.map(shown, ({ depth, isLast, task }): Row => ({
      depth,
      isLast,
      isWaiting: false,
      key: keyOf(false, task),
      task,
    })),
  );
};

/**
 * Whether a row key is still in the rows, decided from its one task: no ordering needed, so a
 * trace that arrives often costs one lookup when the selection is still there.
 */
export const isKept = (trace: Trace, filter: Filter, key: RowKey): boolean =>
  Option.exists(
    Array.findFirst(trace.tasks, (task) => keyOf(true, task) === key || keyOf(false, task) === key),
    (task) =>
      isShown(filter, task) && (key === keyOf(false, task) || task.status === "blocked_on_human"),
  );
