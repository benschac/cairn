import { type Note, operations, TaskId } from "@prddd/contract";
import { Array, Effect, Schema, Struct } from "effect";
import { buildTrace } from "../api.ts";
import { storedNotes } from "../load-trace.ts";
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
    const built = yield* buildTrace(
      includeNotes
        ? storedNotes.pipe(
            Effect.provide(TraceStore.layer),
            Effect.catchTags({ SqlError: Effect.die, MigrationError: Effect.die }),
          )
        : Effect.succeed<ReadonlyArray<Note>>([]),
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
    const trace = built.trace();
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
