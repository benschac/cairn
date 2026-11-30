import { operations, TaskId } from "@prddd/contract";
import { traceOf } from "@prddd/core/trace";
import { Array, Effect, Schema, Struct } from "effect";
import { loadServedTraceInput, loadTraceInput } from "../load-trace.ts";
import { TraceStore } from "../trace-store.ts";
import { OperationContext } from "./run.ts";

class UnknownTask extends Schema.TaggedError<UnknownTask>()("UnknownStatusTask", { task: TaskId }) {
  override get message() {
    return `Unknown task ${this.task}.`;
  }
  operationError() {
    return {
      code: "unknown-task",
      hint: "Call status without a task to see the plan.",
      field: "task",
    };
  }
}

export const statusOperationFor = (includeNotes: boolean) => {
  const run = Effect.fn("statusOperation")(function* ({
    task,
  }: typeof operations.status.input.Type) {
    const messages = yield* (yield* OperationContext).interruptedWarnings;
    const input = yield* (
      includeNotes
        ? loadServedTraceInput.pipe(
            Effect.provide(TraceStore.layer),
            Effect.catchTag("SqlError", Effect.die),
            Effect.catchTag("MigrationError", Effect.die),
          )
        : loadTraceInput
    ).pipe(
      Effect.mapError((error) =>
        Array.isReadonlyArrayEmpty(messages)
          ? error
          : {
              _tag: "StatusWithInterruptedWarnings" as const,
              message: Array.join(Array.prepend(messages, error.message), "\n"),
              operationError: () => error.operationError(),
            },
      ),
    );
    const trace = traceOf(input);
    const selected =
      task === null ? trace.tasks : Array.filter(trace.tasks, (item) => item.id === task);
    if (task !== null && Array.isReadonlyArrayEmpty(selected))
      return yield* new UnknownTask({ task });
    const warnings = Array.appendAll(
      trace.warnings,
      Array.map(messages, (message) => ({
        kind: "interrupted-operation" as const,
        message,
        sha: null,
        taskId: null,
      })),
    );
    return {
      trace: Struct.assign(trace, { tasks: selected, warnings }),
      needsHuman: Array.map(
        Array.filter(selected, (item) => item.status === "blocked_on_human"),
        (item) => ({
          task: item.id,
          reasons: item.gate.reasons,
          action: `A person reviews ${item.id} and runs prd approve ${item.id}.`,
        }),
      ),
    };
  });

  return Struct.assign(operations.status, { run });
};

export const statusOperation = statusOperationFor(true);
