import { TaskId, TaskStatus } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Number, Order, Option, Record, Schema } from "effect";
import { stackRowsOf, statusCountsOf } from "../src/status-tree.ts";

const id = (n: number) => TaskId.make(`t${n + 1}`);

it.prop(
  "every task is counted and follows its parent by one depth",
  [Schema.Array(TaskStatus)],
  ([statuses]) => {
    const tasks = Array.map(statuses, (status, at) => ({
      id: id(at),
      parent: at === 0 ? null : id(Math.floor((at - 1) / 2)),
      status,
    }));
    expect(Number.sumAll(Record.values(statusCountsOf(tasks)))).toBe(tasks.length);
    const rows = stackRowsOf(Array.reverse(tasks));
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
    Array.forEach(rows, (row) => {
      const parent = Array.findFirst(rows, (candidate) => candidate.task.id === row.task.parent);
      expect(row.depth).toBe(Option.match(parent, { onNone: () => 0, onSome: (p) => p.depth + 1 }));
    });
  },
);
