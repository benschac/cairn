import { TaskId, TaskStatus, TraceTask } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Number, Order, Option, Record, Schema } from "effect";
import { statusTreeOf, statusCountsOf } from "../src/status-tree.ts";

const id = (n: number) => TaskId.make(`t${n + 1}`);

it.prop(
  "every task is counted and follows its parent by one depth",
  [TraceTask, Schema.Array(TaskStatus), Schema.Array(Schema.Int)],
  ([base, generated, order]) => {
    const statuses = Array.appendAll(["pending", "done"] as const, generated);
    const tasks = Array.map(statuses, (status, at) => ({
      ...base,
      id: id(at),
      dependsOn: [],
      parent: at < 2 ? null : id(at - 2),
      status,
    }));
    expect(Number.sumAll(Record.values(statusCountsOf(tasks)))).toBe(tasks.length);
    const shuffled = Array.sortWith(
      Array.map(tasks, (task, at) => ({
        task,
        priority: Option.getOrElse(Array.get(order, at), () => -at),
      })),
      (entry) => entry.priority,
      Order.Number,
    );
    const rows = statusTreeOf({ tasks: Array.map(shuffled, ({ task }) => task) });
    expect(
      Array.sort(
        Array.map(rows, (row) => row.task.id),
        Order.String,
      ),
    ).toEqual(
      Array.sort(
        Array.map(tasks, (task) => task.id),
        Order.String,
      ),
    );
    // Stacks are numbered 1, 2 in the order they are displayed, whatever their roots' ids.
    expect(Array.dedupe(Array.map(rows, (row) => row.stack))).toEqual([1, 2]);
    Array.forEach(rows, (row) => {
      const index = Option.getOrThrow(
        Array.findFirstIndex(tasks, (task) => task.id === row.task.id),
      );
      // Both stacks number by the order they are displayed in: the row's root shares its number.
      const root = Option.getOrThrow(
        Array.findFirst(rows, (first) => first.task.id === id(index % 2)),
      );
      expect(row.stack).toBe(root.stack);
      expect(row.waitsOn).toEqual(row.task.waitsOn);
      const parent = Array.findFirst(rows, (candidate) => candidate.task.id === row.task.parent);
      expect(row.depth).toBe(Option.match(parent, { onNone: () => 0, onSome: (p) => p.depth + 1 }));
    });
  },
);
