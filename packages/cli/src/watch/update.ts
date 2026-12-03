import { TaskStatus } from "@prddd/contract";
import { Array, Equal, Match, Number, Option, String, Struct } from "effect";

import { DEFAULT_BASE } from "../commands/link.ts";
import { detailLinesOf, viewerUrlOf } from "./detail.ts";
import { charOf, keysFor } from "./keys.ts";
import type { KeyAction } from "./keys.ts";
import { Message } from "./message.ts";
import type { Command, Key } from "./message.ts";
import type { Filter, WatchModel } from "./model.ts";
import { isKept, rowsOf } from "./rows.ts";
import { symbolsFor } from "./symbols.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type Update = readonly [WatchModel, ReadonlyArray<Command>];

const unchanged = (model: WatchModel): Update => [model, []];

/** The task the selection is on, in the waiting list or the tree, with the trace's feature. */
const selectedTaskOf = (model: WatchModel) =>
  Option.flatMap(Option.all([model.maybeTrace, model.maybeSelected]), ([trace, key]) =>
    Option.map(
      Array.findFirst(
        trace.tasks,
        (task) => key === `waiting:${task.id}` || key === `tree:${task.id}`,
      ),
      (task) => ({ feature: trace.feature, task }),
    ),
  );

/**
 * Keeps the selection on its row, held by key. When the row is gone or filtered out, the selection
 * moves to the row now at its old index, or to the last row; with no selection it takes the first.
 * `before` is the model the selection was made in, `after` the one it has to hold in.
 */
export const reselect = (before: WatchModel, after: WatchModel): WatchModel =>
  Option.match(after.maybeTrace, {
    onNone: () => Struct.assign(after, { maybeSelected: Option.none() }),
    onSome: (trace) => {
      const isStill = Option.exists(after.maybeSelected, (key) => isKept(trace, after.filter, key));
      if (isStill) return after;
      const rows = rowsOf(trace, after.filter);
      const oldIndex = Option.getOrElse(
        Option.flatMap(Option.all([before.maybeTrace, before.maybeSelected]), ([was, key]) =>
          Array.findFirstIndex(rowsOf(was, before.filter), (row) => row.key === key),
        ),
        () => 0,
      );
      const maybeSelected = Option.map(
        Option.orElse(Array.get(rows, oldIndex), () => Array.last(rows)),
        (row) => row.key,
      );
      return Struct.assign(after, {
        detailScroll: 0,
        maybeSelected,
        screen: Option.isSome(maybeSelected) ? after.screen : "tree",
      });
    },
  });

/** Moves the selection `by` rows, or scrolls the detail when the task screen is open. */
const moved = (model: WatchModel, by: number): WatchModel =>
  Option.match(model.maybeTrace, {
    onNone: () => model,
    onSome: (trace) => {
      const rows = rowsOf(trace, model.filter);
      const selectedRow = Option.flatMap(model.maybeSelected, (key) =>
        Array.findFirst(rows, (row) => row.key === key),
      );
      if (model.screen === "task") {
        const lines = Option.match(selectedRow, {
          onNone: () => 0,
          onSome: ({ task }) =>
            Array.length(detailLinesOf(task, symbolsFor(model.terminal.unicode))),
        });
        return Struct.assign(model, {
          detailScroll: Number.clamp(model.detailScroll + by, {
            maximum: Number.max(lines - 1, 0),
            minimum: 0,
          }),
        });
      }
      const at = Option.getOrElse(
        Option.flatMap(model.maybeSelected, (key) =>
          Array.findFirstIndex(rows, (row) => row.key === key),
        ),
        () => (by > 0 ? -1 : Array.length(rows)),
      );
      const maybeSelected = Option.map(
        Array.get(rows, Number.clamp(at + by, { maximum: Array.length(rows) - 1, minimum: 0 })),
        (row) => row.key,
      );
      return Struct.assign(model, {
        detailScroll: Equal.equals(maybeSelected, model.maybeSelected) ? model.detailScroll : 0,
        maybeSelected,
      });
    },
  });

/** The model with a new filter, the selection kept on its row or moved to the nearest one. */
const filtered = (model: WatchModel, filter: Filter): Update => [
  reselect(model, Struct.assign(model, { filter })),
  [],
];

/** The next status filter: all, then each status in contract order, then all again. */
const nextStatus = (current: Option.Option<TaskStatus>): Option.Option<TaskStatus> =>
  Option.match(current, {
    onNone: () => Array.head(TaskStatus.literals),
    onSome: (status) =>
      Option.flatMap(
        Array.findFirstIndex(TaskStatus.literals, (each) => each === status),
        (at) => Array.get(TaskStatus.literals, at + 1),
      ),
  });

const act = (model: WatchModel, action: KeyAction, key: Key): Update => {
  const text = (): string => Option.getOrElse(charOf(key), () => "");
  return Match.value(action).pipe(
    Match.when("move", (): Update => [moved(model, key === "up" || text() === "k" ? -1 : 1), []]),
    Match.when("open", (): Update => [
      Struct.assign(model, { detailScroll: 0, screen: "task" as const }),
      [],
    ]),
    Match.when("back", (): Update => {
      if (model.screen === "task") {
        return [Struct.assign(model, { detailScroll: 0, screen: "tree" as const }), []];
      }
      if (String.isNonEmpty(model.filter.text)) {
        return filtered(model, Struct.assign(model.filter, { text: "" }));
      }
      return [Struct.assign(model, { isShowingHelp: false }), []];
    }),
    Match.when("startFilter", (): Update =>
      filtered(model, Struct.assign(model.filter, { isEditing: true })),
    ),
    Match.when("type", (): Update =>
      filtered(model, Struct.assign(model.filter, { text: `${model.filter.text}${text()}` })),
    ),
    Match.when("erase", (): Update =>
      filtered(
        model,
        Struct.assign(model.filter, {
          text: Array.join(
            Array.dropRight(
              Array.map(
                Array.fromIterable(graphemes.segment(model.filter.text)),
                (part) => part.segment,
              ),
              1,
            ),
            "",
          ),
        }),
      ),
    ),
    Match.when("stopEditing", (): Update =>
      filtered(model, Struct.assign(model.filter, { isEditing: false })),
    ),
    Match.when("cancelEditing", (): Update =>
      filtered(model, Struct.assign(model.filter, { isEditing: false, text: "" })),
    ),
    Match.when("cycleStatus", (): Update =>
      filtered(
        model,
        Struct.assign(model.filter, { maybeStatus: nextStatus(model.filter.maybeStatus) }),
      ),
    ),
    // The task is taken now: the selection may move before the server answers.
    Match.when("openInViewer", (): Update =>
      Option.match(selectedTaskOf(model), {
        onNone: () => unchanged(model),
        onSome: ({ feature, task }): Update => [
          model,
          [{ _tag: "CheckServe", feature, taskId: task.id, url: DEFAULT_BASE }],
        ],
      }),
    ),
    Match.when("toggleHelp", (): Update => [
      Struct.assign(model, { isShowingHelp: !model.isShowingHelp }),
      [],
    ]),
    Match.when("quit", (): Update => [model, [{ _tag: "Quit" }]]),
    Match.exhaustive,
  );
};

/** A key is handled only when a binding in `keysFor` accepts it; any other key changes nothing. */
const pressed = (model: WatchModel, { key }: Message & { readonly _tag: "PressedKey" }): Update =>
  Option.match(
    Array.findFirst(keysFor(model), (binding) => binding.accepts(key)),
    { onNone: () => unchanged(model), onSome: ({ action }) => act(model, action, key) },
  );

/**
 * The one place the model changes. Each message is a fact; the result is the next model and what
 * the loop is to do about it. A message with nothing to change returns the model as it was.
 */
export const update = (model: WatchModel, message: Message): Update =>
  Message.match(message, {
    CheckedServe: ({ isServing, taskId }): Update => {
      const url = viewerUrlOf(taskId);
      return isServing
        ? [
            Struct.assign(model, { maybeNotice: Option.some(`Opened ${taskId} in the viewer`) }),
            [{ _tag: "OpenUrl", taskId, url }],
          ]
        : [Struct.assign(model, { maybeNotice: Option.some(url) }), []];
    },
    FailedTraceLoad: ({ message: text }): Update => [
      Struct.assign(model, { maybeError: Option.some(text) }),
      [],
    ],
    PressedKey: (key) => pressed(model, key),
    ReceivedTrace: ({ trace }): Update => [
      reselect(
        model,
        Struct.assign(model, { maybeError: Option.none(), maybeTrace: Option.some(trace) }),
      ),
      [],
    ],
    Resized: ({ columns, rows }): Update => [Struct.assign(model, { size: { columns, rows } }), []],
    Ticked: ({ now }): Update => [Struct.assign(model, { now }), []],
  });
