import { Slug, TaskId, Trace } from "@prddd/contract";
import { Schema } from "effect";

/** What a person pressed, as the terminal reports it. */
export const Key = Schema.Union([
  Schema.Literals(["up", "down", "enter", "escape", "backspace", "ctrl-c"]),
  Schema.Struct({ char: Schema.String }),
]);
export type Key = typeof Key.Type;

/** What happened, named as a fact. `update` folds each one into the model. */
export const Message = Schema.TaggedUnion({
  /**
   * `prd serve` answered `/api/trace` with this checkout's trace and the task in it, or did not
   * within the check's timeout. `taskId` is the task
   * that was selected when `o` was pressed, wherever the selection has moved since.
   */
  CheckedServe: { isServing: Schema.Boolean, taskId: TaskId },
  /** The trace stream could not build a trace. */
  FailedTraceLoad: { message: Schema.String },
  PressedKey: { key: Key },
  ReceivedTrace: { trace: Trace },
  Resized: { columns: Schema.Int, rows: Schema.Int },
  /** Once a second. */
  Ticked: { now: Schema.DateTimeUtc },
});
export type Message = typeof Message.Type;

/** What `update` asks the loop to do. A command never changes the model itself. */
export const Command = Schema.TaggedUnion({
  /** `feature` and `taskId` are what the served trace has to hold to be this checkout's. */
  CheckServe: { feature: Slug, taskId: TaskId, url: Schema.String },
  OpenUrl: { taskId: TaskId, url: Schema.String },
  Quit: {},
});
export type Command = typeof Command.Type;
