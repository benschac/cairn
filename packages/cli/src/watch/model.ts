import { TaskStatus, Trace } from "@prddd/contract";
import { DateTime, Option, Schema } from "effect";

/** A row of the left pane: `waiting:t12` in the "Waiting on a human" block, `tree:t12` in the stacks. */
export const RowKey = Schema.TemplateLiteral([
  Schema.Literals(["waiting", "tree"]),
  ":",
  Schema.String,
]);
export type RowKey = typeof RowKey.Type;

export const Filter = Schema.Struct({
  isEditing: Schema.Boolean,
  maybeStatus: Schema.Option(TaskStatus),
  text: Schema.String,
});
export type Filter = typeof Filter.Type;

/**
 * Everything the terminal view remembers. It holds the current trace and nothing gathered over the
 * run: the selected task's events are read from the trace when `view` runs.
 */
export const WatchModel = Schema.Struct({
  detailScroll: Schema.Int,
  filter: Filter,
  isShowingHelp: Schema.Boolean,
  /** Shown above the last good trace. */
  maybeError: Schema.Option(Schema.String),
  maybeNotice: Schema.Option(Schema.String),
  maybeSelected: Schema.Option(RowKey),
  maybeTrace: Schema.Option(Trace),
  now: Schema.DateTimeUtc,
  screen: Schema.Literals(["tree", "task"]),
  size: Schema.Struct({ columns: Schema.Int, rows: Schema.Int }),
  terminal: Schema.Struct({ color: Schema.Boolean, unicode: Schema.Boolean }),
});
export type WatchModel = typeof WatchModel.Type;

/** The model before the first trace arrives. */
export const initialModel = (options: {
  readonly color: boolean;
  readonly columns: number;
  readonly now: DateTime.Utc;
  readonly rows: number;
  readonly unicode: boolean;
}): WatchModel => ({
  detailScroll: 0,
  filter: { isEditing: false, maybeStatus: Option.none(), text: "" },
  isShowingHelp: false,
  maybeError: Option.none(),
  maybeNotice: Option.none(),
  maybeSelected: Option.none(),
  maybeTrace: Option.none(),
  now: options.now,
  screen: "tree",
  size: { columns: options.columns, rows: options.rows },
  terminal: { color: options.color, unicode: options.unicode },
});
