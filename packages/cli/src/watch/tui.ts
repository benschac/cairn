import { type Trace as TraceType, Trace } from "@prddd/contract";
import { statusCountsOf, statusTreeOf } from "@prddd/core/status-tree";
import { UiSchema } from "@effect/ui";
import { OpenTui, OpenTuiCommand, OpenTuiSubscription } from "@effect/ui-opentui";
import { RGBA } from "@opentui/core";
import { Array, Match, Number, Record, Schema } from "effect";

/** Spike: `prd watch`'s top line and stack tree drawn with Effect UI on OpenTUI. */
export const WatchModel = Schema.Struct({ trace: Trace, selected: Schema.Number });
export type WatchModel = typeof WatchModel.Type;

export const WatchMessage = UiSchema.TaggedEnum({
  PressedDown: {},
  PressedUp: {},
  PressedQuit: {},
});

const ANSI = {
  text: RGBA.defaultForeground(),
  dim: RGBA.fromIndex(8),
  green: RGBA.fromIndex(2),
  yellow: RGBA.fromIndex(3),
  red: RGBA.fromIndex(1),
  blue: RGBA.fromIndex(4),
  magenta: RGBA.fromIndex(5),
};

const glyphOf = Match.type<TraceType["tasks"][number]["status"]>().pipe(
  Match.when("pending", () => ({ char: "○", fg: ANSI.dim })),
  Match.when("running", () => ({ char: "◐", fg: ANSI.blue })),
  Match.when("blocked_on_human", () => ({ char: "◆", fg: ANSI.yellow })),
  Match.when("failed", () => ({ char: "✗", fg: ANSI.red })),
  Match.when("done", () => ({ char: "●", fg: ANSI.green })),
  Match.when("landed", () => ({ char: "✓", fg: ANSI.magenta })),
  Match.exhaustive,
);

const rowsOf = (model: WatchModel) => statusTreeOf(model.trace);

export const WatchTui = OpenTui.component({
  name: "WatchTui",
  model: WatchModel,
  message: WatchMessage,
  props: Schema.Struct({ trace: Trace }),
}).make({
  init: ($) => $.set({ trace: $.props.trace, selected: 0 }),
  update: {
    PressedDown: ($) =>
      $.evolve({ selected: (at) => Number.min(at + 1, Array.length(rowsOf($.model)) - 1) }),
    PressedUp: ($) => $.evolve({ selected: (at) => Number.max(at - 1, 0) }),
    PressedQuit: ($) => $.run(OpenTuiCommand.quit()),
  },
  subscriptions: () => [
    OpenTuiSubscription.shortcuts([
      { key: "down", message: WatchMessage.PressedDown(), repeat: true },
      { key: "j", message: WatchMessage.PressedDown(), repeat: true },
      { key: "up", message: WatchMessage.PressedUp(), repeat: true },
      { key: "k", message: WatchMessage.PressedUp(), repeat: true },
      { key: "q", message: WatchMessage.PressedQuit() },
    ]),
  ],
  view: (h, model) => {
    const counts = statusCountsOf(model.trace.tasks);
    return h.box.style({ flexDirection: "column", padding: 1, gap: 1, height: "100%" }).children(
      h.text.style({ fg: ANSI.text, flexShrink: 0 }).children(
        h.b(model.trace.feature),
        "  ",
        Array.join(
          Array.map(Record.toEntries(counts), ([status, count]) => `${status} ${count}`),
          " · ",
        ),
      ),
      h.scrollbox
        .style({ border: true, borderColor: ANSI.dim, flexGrow: 1, flexShrink: 1 })
        .children(
          Array.map(rowsOf(model), (row, at) => {
            const glyph = glyphOf(row.task.status);
            const selected = at === model.selected;
            return h.text
              .style({ bg: selected ? ANSI.dim : undefined })
              .children(
                Array.join(Array.replicate("  ", row.depth), ""),
                h.span.style({ fg: glyph.fg }).children(glyph.char),
                ` ${row.task.id} ${row.task.title}`,
              );
          }),
        ),
      h.text.style({ fg: ANSI.dim, flexShrink: 0 }).children("↑↓/jk: move  q: quit"),
    );
  },
});
