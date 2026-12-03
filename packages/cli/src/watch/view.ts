import type { Trace } from "@prddd/contract";
import { TaskStatus } from "@prddd/contract";
import { statusCountsOf } from "@prddd/core/status-tree";
import { Array, DateTime, Duration, Match, Number, Option, String, Struct } from "effect";

import { detailLinesOf } from "./detail.ts";
import { keysFor } from "./keys.ts";
import type { DetailLine, Piece, Tone } from "./detail.ts";
import { blank, plain, put } from "./frame.ts";
import type { Frame, Style } from "./frame.ts";
import type { WatchModel } from "./model.ts";
import { rowsOf } from "./rows.ts";
import type { Row } from "./rows.ts";
import { symbolsFor } from "./symbols.ts";
import type { Symbols } from "./symbols.ts";

/**
 * Columns a row keeps for its marker, connector, symbol, ID and gate marker before any indent: a deep
 * row gives up indent, never its status or its ID.
 */
const INDENT_RESERVE = 24;

/** Columns between two keys on the bottom line. */
const KEY_GAP = 3;

/** At this width or more, the tree and the selected task show side by side. */
const TWO_PANES = 100;

const colourOf: { readonly [S in TaskStatus]: NonNullable<Style["fg"]> } = {
  blocked_on_human: "yellow",
  done: "green",
  failed: "red",
  landed: "magenta",
  pending: "grey",
  running: "blue",
};

/** How a tone is drawn. Colour only ever sits beside a symbol or a word, so `color: false` loses nothing. */
const styleOf = (model: WatchModel, tone: Tone | "inverse"): Style =>
  Match.value(tone).pipe(
    Match.when("plain", () => plain),
    Match.when("bold", () => Struct.assign(plain, { bold: true })),
    Match.when("dim", () => Struct.assign(plain, { dim: true })),
    Match.when("inverse", () => Struct.assign(plain, { inverse: true })),
    Match.orElse((status) =>
      Struct.assign(plain, { fg: model.terminal.color ? colourOf[status] : null }),
    ),
  );

const widthOf = (text: string) => Array.length(Array.fromIterable(text));

/** The text cut to `room` columns, ending in an ellipsis. */
const clipped = (text: string, room: number, unicode: boolean) => {
  const chars = Array.fromIterable(text);
  const dots = unicode ? "…" : "...";
  return Array.length(chars) <= room
    ? text
    : `${Array.join(Array.take(chars, Number.max(room - Array.length(Array.fromIterable(dots)), 0)), "")}${dots}`;
};

/** Draws pieces one after another from `x`, each clipped to what is left of `width`. */
const drawPieces = (
  model: WatchModel,
  frame: Frame,
  x: number,
  y: number,
  width: number,
  pieces: ReadonlyArray<Piece>,
  override: Option.Option<Tone | "inverse"> = Option.none(),
): Frame =>
  Array.reduce(pieces, { at: 0, frame }, (state, piece) => ({
    at: state.at + widthOf(piece.text),
    frame: put(
      state.frame,
      x + state.at,
      y,
      model.terminal.unicode ? piece.text : String.replace(/[^\x20-\x7e]/gu, "?")(piece.text),
      styleOf(
        model,
        Option.getOrElse(override, () => piece.tone),
      ),
      width - state.at,
      model.terminal.unicode,
    ),
  })).frame;

const elapsedText = (milliseconds: number) => {
  const seconds = Math.floor(Number.max(milliseconds, 0) / 1000);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return Match.value({ days, hours, minutes }).pipe(
    Match.when({ days: Number.isGreaterThan(0) }, () => `${days}d ${hours}h`),
    Match.when({ hours: Number.isGreaterThan(0) }, () => `${hours}h ${minutes}m`),
    Match.when({ minutes: Number.isGreaterThan(0) }, () => `${minutes}m ${seconds % 60}s`),
    Match.orElse(() => `${seconds}s`),
  );
};

/** The time since the earliest event, or nothing when the run has no events. */
const sinceFirstEvent = (trace: Trace, now: DateTime.Utc): Option.Option<string> =>
  Option.map(
    Array.match(
      Array.flatMap(trace.tasks, (task) =>
        Array.appendAll(
          Array.map(task.events, (event) => event.ts),
          Array.map(task.usageEvents, (event) => event.ts),
        ),
      ),
      {
        onEmpty: () => Option.none<DateTime.Utc>(),
        onNonEmpty: (stamps) => Option.some(Array.min(stamps, DateTime.Order)),
      },
    ),
    (first) => elapsedText(Duration.toMillis(DateTime.distance(first, now))),
  );

/** Known billed cost, then `+N unknown` for attempts that have none. */
const costText = (trace: Trace) => {
  const usd = Number.sumAll(
    Array.map(trace.tasks, (task) =>
      Option.getOrElse(Option.fromNullOr(task.usage.billed.usd), () => 0),
    ),
  );
  const unknown = Number.sumAll(
    Array.map(trace.tasks, (task) => task.usage.billed.unknownAttempts),
  );
  return unknown > 0 ? `$${usd.toFixed(2)} +${unknown} unknown` : `$${usd.toFixed(2)}`;
};

const topLine = (model: WatchModel, trace: Trace, frame: Frame): Frame => {
  const symbols = symbolsFor(model.terminal.unicode);
  const counts = statusCountsOf(trace.tasks);
  const summary: ReadonlyArray<Piece> = Array.flatten([
    Array.flatMap(TaskStatus.literals, (status): ReadonlyArray<Piece> => [
      { text: "  ", tone: "plain" },
      { text: symbols.status[status].symbol, tone: status },
      { text: ` ${counts[status]}`, tone: "plain" },
    ]),
    [{ text: `  ${costText(trace)}`, tone: "plain" }] satisfies ReadonlyArray<Piece>,
    Option.match(sinceFirstEvent(trace, model.now), {
      onNone: () => [],
      onSome: (text): ReadonlyArray<Piece> => [{ text: `  ${text}`, tone: "dim" }],
    }),
  ]);
  // The feature gives way to the summary, never the other way round.
  const room = Number.max(
    model.size.columns - Number.sumAll(Array.map(summary, (piece) => widthOf(piece.text))),
    12,
  );
  const feature = clipped(trace.feature, room, model.terminal.unicode);
  return drawPieces(
    model,
    frame,
    0,
    0,
    model.size.columns,
    Array.prepend(summary, { text: feature, tone: "bold" }),
  );
};

interface Line {
  readonly isSelected: boolean;
  readonly pieces: ReadonlyArray<Piece>;
  readonly row: Option.Option<Row>;
}

const textLine = (text: string, tone: Tone): Line => ({
  isSelected: false,
  pieces: [{ text, tone }],
  row: Option.none(),
});

const rowLine = (row: Row, isSelected: boolean, symbols: Symbols, width: number): Line => {
  const marker = isSelected ? symbols.selected : " ";
  const connector = Match.value(row).pipe(
    Match.when({ isWaiting: true }, () => ""),
    Match.when({ depth: Number.isLessThanOrEqualTo(0) }, () => ""),
    Match.orElse(
      () =>
        `${String.repeat(Number.min(3 * (row.depth - 1), Number.max(width - INDENT_RESERVE, 0)))(" ")}${row.isLast ? symbols.lastBranch : symbols.branch}`,
    ),
  );
  return {
    isSelected,
    pieces: [
      { text: `${marker} ${connector}`, tone: "plain" },
      { text: symbols.status[row.task.status].symbol, tone: row.task.status },
      { text: ` ${row.task.id} ${row.task.title}`, tone: "plain" },
    ],
    row: Option.some(row),
  };
};

/** The left pane's lines: the block of waiting tasks, then the stacks. */
const treeLines = (
  model: WatchModel,
  rows: ReadonlyArray<Row>,
  width: number,
): ReadonlyArray<Line> => {
  const symbols = symbolsFor(model.terminal.unicode);
  const waiting = Array.filter(rows, (row) => row.isWaiting);
  const stacks = Array.filter(rows, (row) => !row.isWaiting);
  const lineOf = (row: Row) =>
    rowLine(
      row,
      Option.exists(model.maybeSelected, (key) => key === row.key),
      symbols,
      width,
    );
  return Array.flatten([
    Array.match(waiting, {
      onEmpty: () => [],
      onNonEmpty: (found) =>
        Array.flatten([
          [textLine(`Waiting on a human (${Array.length(found)})`, "bold")],
          Array.map(found, lineOf),
          [textLine("", "plain")],
        ]),
    }),
    Array.match(stacks, {
      onEmpty: () => [textLine("No task matches the filter.", "dim")],
      onNonEmpty: (found) => Array.prepend(Array.map(found, lineOf), textLine("Stacks", "bold")),
    }),
  ]);
};

const drawTree = (
  model: WatchModel,
  frame: Frame,
  x: number,
  y: number,
  width: number,
  height: number,
  rows: ReadonlyArray<Row>,
): Frame => {
  const symbols = symbolsFor(model.terminal.unicode);
  const lines = treeLines(model, rows, width);
  const selectedAt = Option.getOrElse(
    Array.findFirstIndex(lines, (line) => line.isSelected),
    () => 0,
  );
  const start = Number.clamp(selectedAt - Math.floor(height / 2), {
    maximum: Number.max(Array.length(lines) - height, 0),
    minimum: 0,
  });
  return Array.reduce(Array.take(Array.drop(lines, start), height), frame, (drawn, line, at) => {
    const filled = line.isSelected
      ? put(drawn, x, y + at, String.repeat(width)(" "), styleOf(model, "inverse"), width)
      : drawn;
    const isGated = Option.exists(line.row, (row) => row.task.gate.required);
    const room = isGated ? width - widthOf(symbols.gate) - 1 : width;
    const text = drawPieces(
      model,
      filled,
      x,
      y + at,
      room,
      line.pieces,
      line.isSelected ? Option.some("inverse") : Option.none(),
    );
    return isGated
      ? put(
          text,
          x + width - widthOf(symbols.gate),
          y + at,
          symbols.gate,
          styleOf(model, line.isSelected ? "inverse" : "blocked_on_human"),
          widthOf(symbols.gate),
          model.terminal.unicode,
        )
      : text;
  });
};

const drawDetail = (
  model: WatchModel,
  frame: Frame,
  x: number,
  y: number,
  width: number,
  height: number,
  lines: ReadonlyArray<DetailLine>,
): Frame => {
  const start = Number.clamp(model.detailScroll, {
    maximum: Number.max(Array.length(lines) - 1, 0),
    minimum: 0,
  });
  return Array.reduce(Array.take(Array.drop(lines, start), height), frame, (drawn, pieces, at) =>
    drawPieces(model, drawn, x, y + at, width, pieces),
  );
};

/**
 * The keys `update` acts on now, packed into as many bottom lines as the width needs, so no key that
 * works is cut off in a narrow terminal.
 */
const legendOf = (model: WatchModel): ReadonlyArray<string> =>
  Array.reduce(
    Array.map(keysFor(model), ({ label, name }) => `${name}: ${label}`),
    [""],
    (lines, entry) => {
      const last = Option.getOrElse(Array.last(lines), () => "");
      return String.isEmpty(last)
        ? Array.append(Array.dropRight(lines, 1), entry)
        : widthOf(last) + KEY_GAP + widthOf(entry) <= model.size.columns
          ? Array.append(Array.dropRight(lines, 1), `${last}${String.repeat(KEY_GAP)(" ")}${entry}`)
          : Array.append(lines, entry);
    },
  );

/** What sits between the body and the keys: the notice, the filter, and the key list when it is open. */
const footersOf = (model: WatchModel): ReadonlyArray<Line> => {
  const symbols = symbolsFor(model.terminal.unicode);
  const hasFilter =
    String.isNonEmpty(model.filter.text) ||
    model.filter.isEditing ||
    Option.isSome(model.filter.maybeStatus);
  const keyList = model.isShowingHelp
    ? Array.map(keysFor(model), ({ help, name }) =>
        textLine(`${String.padEnd(12)(name)} ${help}`, "plain"),
      )
    : [];
  return Array.appendAll(
    Array.getSomes([
      Option.map(model.maybeNotice, (notice) => textLine(notice, "plain")),
      hasFilter
        ? Option.some(
            textLine(
              `Filter: ${model.filter.text}${model.filter.isEditing ? "_" : ""}${Option.match(
                model.filter.maybeStatus,
                {
                  onNone: () => "",
                  onSome: (status) => `  status: ${symbols.status[status].word}`,
                },
              )}`,
              "plain",
            ),
          )
        : Option.none(),
    ]),
    keyList,
  );
};

const bodyOf = (model: WatchModel, trace: Trace, frame: Frame): Frame => {
  const { columns, rows: height } = model.size;
  const symbols = symbolsFor(model.terminal.unicode);
  const footers = footersOf(model);
  const top = Option.isSome(model.maybeError) ? 2 : 1;
  const bodyHeight = Number.max(
    height - Array.length(legendOf(model)) - top - Array.length(footers),
    0,
  );
  const rows = rowsOf(trace, model.filter);
  const selected = Option.flatMap(model.maybeSelected, (key) =>
    Array.findFirst(rows, (row) => row.key === key),
  );
  const detail = Option.match(selected, {
    onNone: () =>
      [[{ text: "No task selected.", tone: "dim" }]] satisfies ReadonlyArray<DetailLine>,
    onSome: ({ task }) => detailLinesOf(task, symbols),
  });
  // The task screen is the task alone at any width; the tree beside the task is the wide tree screen.
  const isSplit = columns >= TWO_PANES && model.screen === "tree";
  const treeWidth = isSplit ? Number.max(36, Math.floor(columns * 0.45)) : columns;
  const withBody = isSplit
    ? Array.reduce(Array.range(0, bodyHeight - 1), frame, (drawn, at) =>
        put(drawn, treeWidth, top + at, symbols.divider, styleOf(model, "dim"), 1),
      )
    : frame;
  const withPanes =
    model.screen === "tree"
      ? drawTree(model, withBody, 0, top, treeWidth, bodyHeight, rows)
      : withBody;
  const withDetail = isSplit
    ? drawDetail(model, withPanes, treeWidth + 1, top, columns - treeWidth - 1, bodyHeight, detail)
    : model.screen === "task"
      ? drawDetail(model, withPanes, 0, top, columns, bodyHeight, detail)
      : withPanes;
  return Array.reduce(footers, withDetail, (drawn, footer, at) =>
    drawPieces(model, drawn, 0, top + bodyHeight + at, columns, footer.pieces),
  );
};

/**
 * The whole screen for a model: the top line, the tree beside the selected task (or alone in a narrow
 * terminal), or the selected task alone on the task screen, and the bottom line of keys. It is pure and knows nothing of
 * the terminal beyond `Frame`.
 */
export const view = (model: WatchModel): Frame => {
  const { columns, rows } = model.size;
  const empty = blank(columns, rows);
  const withError = Option.match(model.maybeError, {
    onNone: () => empty,
    onSome: (message) =>
      drawPieces(model, empty, 0, 1, columns, [{ text: `Error: ${message}`, tone: "failed" }]),
  });
  const withTop = Option.match(model.maybeTrace, {
    onNone: () =>
      Array.reduce(
        footersOf(model),
        drawPieces(model, withError, 0, 0, columns, [
          { text: "prd watch", tone: "bold" },
          { text: "  waiting for the first trace", tone: "dim" },
        ]),
        (drawn, footer, at) =>
          drawPieces(
            model,
            drawn,
            0,
            (Option.isSome(model.maybeError) ? 2 : 1) + at,
            columns,
            footer.pieces,
          ),
      ),
    onSome: (trace) => bodyOf(model, trace, topLine(model, trace, withError)),
  });
  const legend = legendOf(model);
  return Array.reduce(legend, withTop, (drawn, line, at) =>
    drawPieces(model, drawn, 0, rows - Array.length(legend) + at, columns, [
      { text: line, tone: "dim" },
    ]),
  );
};
