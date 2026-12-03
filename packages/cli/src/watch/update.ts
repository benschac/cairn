import { Array, Equal, Match, Number, Option, Struct } from "effect";

import { detailLinesOf, viewerUrlOf } from "./detail.ts";
import { Message } from "./message.ts";
import type { Command } from "./message.ts";
import type { WatchModel } from "./model.ts";
import { isKept, rowsOf } from "./rows.ts";
import { symbolsFor } from "./symbols.ts";

type Update = readonly [WatchModel, ReadonlyArray<Command>];

const unchanged = (model: WatchModel): Update => [model, []];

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

const pressed = (model: WatchModel, key: Message & { readonly _tag: "PressedKey" }): Update =>
  Match.value(key.key).pipe(
    Match.when("down", (): Update => [moved(model, 1), []]),
    Match.when("up", (): Update => [moved(model, -1), []]),
    Match.when("ctrl-c", (): Update => [model, [{ _tag: "Quit" }]]),
    Match.orElse(() => unchanged(model)),
  );

/**
 * The one place the model changes. Each message is a fact; the result is the next model and what
 * the loop is to do about it. A message with nothing to change returns the model as it was.
 */
export const update = (model: WatchModel, message: Message): Update =>
  Message.match(message, {
    CheckedServe: ({ isServing }): Update =>
      Option.match(
        Option.flatMap(Option.all([model.maybeTrace, model.maybeSelected]), ([trace, key]) =>
          Array.findFirst(
            trace.tasks,
            (task) => key === `waiting:${task.id}` || key === `tree:${task.id}`,
          ),
        ),
        {
          onNone: () => unchanged(model),
          onSome: (task): Update => {
            const url = viewerUrlOf(task.id);
            return isServing
              ? [
                  Struct.assign(model, {
                    maybeNotice: Option.some(`Opened ${task.id} in the viewer`),
                  }),
                  [{ _tag: "OpenUrl", url }],
                ]
              : [Struct.assign(model, { maybeNotice: Option.some(url) }), []];
          },
        },
      ),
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
