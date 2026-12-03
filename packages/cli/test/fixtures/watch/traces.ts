import { TaskId, Trace } from "@prddd/contract";
import type { StatusEvent, TraceTask } from "@prddd/contract";
import { Array, DateTime, Option, Schema, String, Struct } from "effect";
import { readFileSync } from "node:fs";

/**
 * This repository's trace, as `prd status --json` builds it: the viewer's bundled demo is a copy of
 * it, kept in step with the manifest.
 */
export const repoTrace: Trace = Schema.decodeSync(Schema.fromJsonString(Trace))(
  readFileSync(new URL("../../../../../apps/viewer/src/demo-trace.json", import.meta.url), "utf8"),
);

const taskId = (n: number) => Schema.decodeSync(TaskId)(`m${n}`);

const template = Option.getOrThrow(Array.head(repoTrace.tasks));

/** `count` tasks in stacks of ten, none with an event, each a copy of a real task's shape. */
export const syntheticTrace = (count: number): Trace =>
  Struct.assign(repoTrace, {
    tasks: Array.makeBy(count, (at): TraceTask => {
      const id = taskId(at + 1);
      const parent = at % 10 === 0 ? null : taskId(at);
      return Struct.assign(template, {
        attempts: [],
        branch: `synthetic/${String.padStart(2, "0")(`${at + 1}`)}-task`,
        commits: [],
        dependsOn: parent === null ? [] : [parent],
        events: [],
        id,
        parent,
        status: "pending" as const,
        title: `Synthetic task ${at + 1}`,
        usageEvents: [],
        waitedOnBy: [],
        waitsOn: [],
      });
    }),
  });

/** The `n`th event of a run, a running event on task `n` modulo the task count. */
const eventOf = (id: TaskId, n: number): StatusEvent => ({
  actor: "orchestrator",
  status: "running",
  taskId: id,
  ts: DateTime.makeUnsafe(1_780_000_000_000 + n * 1000),
  v: 1,
});

/** The trace with one more event, on the task `n` modulo the task count. Other tasks are shared, not copied. */
export const withEvent = (trace: Trace, n: number): Trace => {
  const at = n % Array.length(trace.tasks);
  return Struct.assign(trace, {
    tasks: Option.getOrElse(
      Array.modify(trace.tasks, at, (task) =>
        Struct.assign(task, { events: Array.append(task.events, eventOf(task.id, n)) }),
      ),
      () => trace.tasks,
    ),
  });
};
