import { Slug, TaskId, TaskStatus } from "@prddd/contract";
import type { Trace } from "@prddd/contract";
import { statusCountsOf } from "@prddd/core/status-tree";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Option, Schema, String, Struct } from "effect";

import { blank, textOf } from "../../src/watch/frame.ts";
import type { Frame } from "../../src/watch/frame.ts";
import { Message } from "../../src/watch/message.ts";
import type { Command } from "../../src/watch/message.ts";
import { initialModel } from "../../src/watch/model.ts";
import type { WatchModel } from "../../src/watch/model.ts";
import { rowsOf } from "../../src/watch/rows.ts";
import { update } from "../../src/watch/update.ts";
import { view } from "../../src/watch/view.ts";
import { repoTrace, syntheticTrace, withEvent } from "../fixtures/watch/traces.ts";

const now = DateTime.makeUnsafe("2026-12-02T00:00:00Z");
const fresh = { isEditing: false, maybeStatus: Option.none(), text: "" };

const modelOf = (
  trace: Trace,
  size: { columns: number; rows: number },
  terminal = { color: true, unicode: true },
) =>
  update(
    initialModel({ ...terminal, ...size, now }),
    Message.cases.ReceivedTrace.make({ trace }),
  )[0];

/** The symbols the spec names, written out so a swapped pair in `symbols.ts` fails here. */
const unicodeSymbols = {
  blocked_on_human: "⚑",
  done: "✓",
  failed: "✕",
  landed: "⇡",
  pending: "○",
  running: "◐",
} as const;

const wide = { columns: 160, rows: 50 };
const narrow = { columns: 80, rows: 30 };
const rowCount = Array.length(rowsOf(repoTrace, fresh));

/** The model with the `index`th row selected, as a run of Down keys would leave it. */
const selecting = (model: WatchModel, index: number) =>
  Struct.assign(model, {
    maybeSelected: Option.map(Array.get(rowsOf(repoTrace, fresh), index), (row) => row.key),
  });

const keyDown = Message.cases.PressedKey.make({ key: "down" });
const keyUp = Message.cases.PressedKey.make({ key: "up" });

const apply = (model: WatchModel, messages: ReadonlyArray<Message>) =>
  Array.reduce(messages, [model, [] as ReadonlyArray<Command>] as const, ([current], message) =>
    update(current, message),
  );

const textLines = (frame: Frame) => textOf(frame);
const joined = (frame: Frame) => Array.join(textOf(frame), "\n");
const leftPane = (frame: Frame, width: number) =>
  Array.map(textLines(frame), (line) => String.slice(0, width)(line));

const Index = Schema.Int.check(Schema.isBetween({ maximum: rowCount - 1, minimum: 0 }));

it.prop(
  "draws this repo's trace: the top line's counts are statusCountsOf and each row's symbol its task's status",
  [Index],
  ([index]) => {
    const model = selecting(modelOf(repoTrace, wide), index);
    const lines = textLines(view(model));
    const counts = statusCountsOf(repoTrace.tasks);
    Array.forEach(TaskStatus.literals, (status) => {
      expect(lines[0]).toContain(`${unicodeSymbols[status]} ${counts[status]}`);
    });
    const drawn = Array.getSomes(
      Array.map(leftPane(view(model), 45), (line) =>
        Option.fromNullOr(/([○◐⚑✕✓⇡]) (t\d+) /u.exec(line)),
      ),
    );
    expect(Array.length(drawn)).toBeGreaterThan(20);
    Array.forEach(drawn, ([, symbol, id]) => {
      expect(
        Option.map(
          Array.findFirst(repoTrace.tasks, (task) => task.id === id),
          (task) => unicodeSymbols[task.status],
        ),
      ).toEqual(Option.some(symbol));
    });
  },
);

it("shows both panes at 160 x 50 and the tree alone at 80 x 30", () => {
  const both = joined(view(modelOf(repoTrace, wide)));
  expect(both).toContain("Stacks");
  expect(both).toContain("Branch");
  expect(both).toContain("http://localhost:4310/task/t1");
  const alone = joined(view(modelOf(repoTrace, narrow)));
  expect(alone).toContain("Stacks");
  expect(alone).not.toContain("Branch");
  const task = joined(view(Struct.assign(modelOf(repoTrace, narrow), { screen: "task" as const })));
  expect(task).toContain("Branch");
  expect(task).not.toContain("Stacks");
  const wideTask = joined(
    view(Struct.assign(modelOf(repoTrace, wide), { screen: "task" as const })),
  );
  expect(wideTask).toContain("Branch");
  expect(wideTask).not.toContain("Stacks");
});

it("gives the tree max(36, 45%) of the width and a column to the divider", () => {
  const lines = textLines(view(modelOf(repoTrace, wide)));
  expect(lines[2]?.[72]).toBe("│");
  const minimum = textLines(view(modelOf(repoTrace, { columns: 100, rows: 30 })));
  expect(minimum[2]?.[45]).toBe("│");
});

it.prop(
  "draws the same text with colour on and off, so colour never carries information alone",
  [Index],
  ([index]) => {
    const colour = view(selecting(modelOf(repoTrace, wide), index));
    const none = view(selecting(modelOf(repoTrace, wide, { color: false, unicode: true }), index));
    expect(textOf(colour)).toEqual(textOf(none));
    expect(Array.some(colour.cells, (cell) => cell.style.fg !== null)).toBe(true);
    expect(Array.every(none.cells, (cell) => cell.style.fg === null)).toBe(true);
  },
);

it.prop(
  "draws nothing but printable ASCII when the terminal is not Unicode",
  [Index],
  ([index]) => {
    const frame = view(
      selecting(modelOf(repoTrace, wide, { color: false, unicode: false }), index),
    );
    Array.forEach(textOf(frame), (line) => {
      expect(line).toMatch(/^[\x20-\x7e]*$/u);
    });
  },
);

it("lists every blocked task in a block above the stacks", () => {
  const blocked = Array.map(Array.take(repoTrace.tasks, 3), (task) => task.id);
  const trace = Struct.assign(repoTrace, {
    tasks: Array.map(repoTrace.tasks, (task) =>
      Array.contains(blocked, task.id)
        ? Struct.assign(task, { status: "blocked_on_human" as const })
        : task,
    ),
  });
  const lines = leftPane(view(modelOf(trace, wide)), 72);
  expect(lines[1]).toContain("Waiting on a human (3)");
  Array.forEach([2, 3, 4], (at) => {
    expect(lines[at]).toMatch(/⚑ t\d+ /);
  });
  expect(String.trim(lines[5] ?? "")).toBe("");
  expect(lines[6]).toContain("Stacks");
});

it("shows a failed load above the last good trace, and a good trace clears it", () => {
  const model = modelOf(repoTrace, wide);
  const [failed, commands] = update(
    model,
    Message.cases.FailedTraceLoad.make({ message: "events.jsonl line 3 is not JSON" }),
  );
  expect(commands).toEqual([]);
  const lines = textLines(view(failed));
  expect(lines[1]).toContain("Error: events.jsonl line 3 is not JSON");
  expect(lines[0]).toContain(repoTrace.feature);
  expect(Option.isSome(failed.maybeTrace)).toBe(true);
  const [cleared] = update(failed, Message.cases.ReceivedTrace.make({ trace: repoTrace }));
  expect(textLines(view(cleared))[1]).not.toContain("Error");
});

it("changes only the top line when a second ticks by", () => {
  const model = modelOf(repoTrace, wide);
  const later = DateTime.add(now, { days: 1 });
  const [ticked, commands] = update(model, Message.cases.Ticked.make({ now: later }));
  expect(commands).toEqual([]);
  const before = textLines(view(model));
  const after = textLines(view(ticked));
  expect(after[0]).not.toBe(before[0]);
  expect(Array.drop(after, 1)).toEqual(Array.drop(before, 1));
});

it("redraws at the new size", () => {
  const [resized] = update(
    modelOf(repoTrace, wide),
    Message.cases.Resized.make({ columns: 80, rows: 30 }),
  );
  const frame = view(resized);
  expect([frame.columns, frame.rows]).toEqual([80, 30]);
});

const small = syntheticTrace(60);
const SmallIndex = Schema.Int.check(Schema.isBetween({ maximum: 59, minimum: 0 }));

it.prop(
  "keeps the selection on its row when a trace arrives, and moves it to the row now at its old index when the row is gone",
  [SmallIndex],
  ([index]) => {
    const model = Struct.assign(modelOf(small, wide), {
      maybeSelected: Option.map(Array.get(rowsOf(small, fresh), index), (row) => row.key),
    });
    const selected = Option.getOrThrow(model.maybeSelected);
    const same = apply(model, [
      Message.cases.ReceivedTrace.make({ trace: withEvent(small, 3) }),
    ])[0];
    expect(same.maybeSelected).toEqual(Option.some(selected));
    const id = Option.getOrThrow(Array.get(String.split(selected, ":"), 1));
    const without = Struct.assign(small, {
      tasks: Array.filter(small.tasks, (task) => task.id !== id),
    });
    const next = apply(model, [Message.cases.ReceivedTrace.make({ trace: without })])[0];
    const rows = rowsOf(without, fresh);
    expect(next.maybeSelected).toEqual(
      Option.map(
        Option.orElse(Array.get(rows, index), () => Array.last(rows)),
        (row) => row.key,
      ),
    );
  },
);

it("moves the selection with Up and Down, stops at both ends and ignores a key it has no use for", () => {
  const model = modelOf(repoTrace, wide);
  const first = Option.getOrThrow(model.maybeSelected);
  expect(first).toMatch(/^tree:/u);
  const [down] = apply(model, [keyDown]);
  expect(down.maybeSelected).not.toEqual(Option.some(first));
  expect(apply(down, [keyUp])[0].maybeSelected).toEqual(Option.some(first));
  expect(apply(model, [keyUp])[0]).toEqual(model);
  const last = apply(
    model,
    Array.makeBy(rowCount + 5, () => keyDown),
  )[0];
  expect(last.maybeSelected).toEqual(
    Option.map(Array.last(rowsOf(repoTrace, fresh)), (row) => row.key),
  );
  const [ignored, commands] = update(model, Message.cases.PressedKey.make({ key: { char: "z" } }));
  expect([ignored, commands]).toEqual([model, []]);
  expect(update(model, Message.cases.PressedKey.make({ key: "ctrl-c" }))[1]).toEqual([
    { _tag: "Quit" },
  ]);
});

it("opens the viewer link once the server answers, and shows it when it does not", () => {
  const model = modelOf(repoTrace, wide);
  const taskId = TaskId.make("t1");
  const [open, commands] = update(
    model,
    Message.cases.CheckedServe.make({ isServing: true, taskId }),
  );
  expect(commands).toEqual([{ _tag: "OpenUrl", taskId, url: "http://localhost:4310/task/t1" }]);
  expect(joined(view(open))).toContain("Opened t1 in the viewer");
  const [shown, none] = update(
    model,
    Message.cases.CheckedServe.make({ isServing: false, taskId }),
  );
  expect(none).toEqual([]);
  expect(joined(view(shown))).toContain("http://localhost:4310/task/t1");
});

it("draws a blank frame the size it was given before any trace arrives", () => {
  const frame = view(initialModel({ color: true, columns: 40, now, rows: 5, unicode: true }));
  expect(textOf(frame)[0]).toContain("waiting for the first trace");
  expect(frame.cells).toHaveLength(blank(40, 5).cells.length);
});

it("keeps the status counts on the top line when the feature's name is long", () => {
  const long = Struct.assign(repoTrace, {
    feature: Schema.decodeSync(Slug)(String.repeat(68)("a")),
  });
  const top = Option.getOrThrow(Array.head(textOf(view(modelOf(long, narrow)))));
  Array.forEach(TaskStatus.literals, (status) => {
    expect(top).toContain(unicodeSymbols[status]);
  });
  expect(top).toContain("…");
});

it("keeps a deep row's status symbol and ID in a narrow tree", () => {
  const frame = view(modelOf(repoTrace, { columns: 100, rows: 50 }));
  const rows = Array.filter(leftPane(frame, 45), (line) => /[├└]/u.test(line));
  expect(Array.length(rows)).toBeGreaterThan(5);
  Array.forEach(rows, (line) => {
    expect(line).toMatch(/[├└]─ [○◐⚑✕✓⇡] t\d+ /u);
  });
});

it("stops scrolling the detail at its last line and scrolls back at the first press", () => {
  const model = Struct.assign(modelOf(repoTrace, narrow), { screen: "task" as const });
  const [scrolled] = apply(
    model,
    Array.makeBy(400, () => keyDown),
  );
  const [back] = apply(scrolled, [keyUp]);
  expect(scrolled.detailScroll - back.detailScroll).toBe(1);
  expect(textOf(view(back))).not.toEqual(textOf(view(scrolled)));
});
