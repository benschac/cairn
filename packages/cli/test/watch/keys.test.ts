import { TaskId, TaskStatus } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Effect, Option, String, Struct } from "effect";

import { textOf } from "../../src/watch/frame.ts";
import type { Frame } from "../../src/watch/frame.ts";
import { keysFor } from "../../src/watch/keys.ts";
import { Key, Message } from "../../src/watch/message.ts";
import type { Command } from "../../src/watch/message.ts";
import { initialModel } from "../../src/watch/model.ts";
import type { WatchModel } from "../../src/watch/model.ts";
import { rowsOf } from "../../src/watch/rows.ts";
import { LastFrame, MemoryScreen, Screen } from "../../src/watch/screen.ts";
import { update } from "../../src/watch/update.ts";
import { view } from "../../src/watch/view.ts";
import { repoTrace } from "../fixtures/watch/traces.ts";

const now = DateTime.makeUnsafe("2026-12-02T00:00:00Z");
const fresh = { isEditing: false, maybeStatus: Option.none(), text: "" };
const rowCount = Array.length(rowsOf(repoTrace, fresh));
// Tall enough for every row, so the frame shows what the model holds.
const size = { columns: 160, rows: rowCount + 40 };

const start = update(
  initialModel({ color: true, unicode: true, ...size, now }),
  Message.cases.ReceivedTrace.make({ trace: repoTrace }),
)[0];

const pressing = (...keys: ReadonlyArray<Key>) =>
  Array.map(keys, (key) => Message.cases.PressedKey.make({ key }));
const chars = (text: string) => Array.map(Array.fromIterable(text), (char) => ({ char }));

/** Feeds the messages one after another, collecting every command they gave. */
const run = (model: WatchModel, messages: ReadonlyArray<Message>) =>
  Array.reduce(
    messages,
    [model, [] as ReadonlyArray<Command>] as const,
    ([current, commands], message) => {
      const [next, more] = update(current, message);
      return [next, Array.appendAll(commands, more)] as const;
    },
  );

const after = (model: WatchModel, ...keys: ReadonlyArray<Key>) => run(model, pressing(...keys))[0];

/** The frame the model draws, read back from a `MemoryScreen`. */
const drawn = (model: WatchModel) =>
  Effect.gen(function* () {
    const screen = yield* Screen;
    yield* screen.draw(view(model));
    const last = yield* LastFrame;
    const frame = yield* last.frame;
    return Option.getOrThrow(frame);
  }).pipe(Effect.provide(MemoryScreen));

const statusWords = {
  blocked_on_human: "blocked on a human",
  done: "done",
  failed: "failed",
  landed: "landed",
  pending: "pending",
  running: "running",
} as const;
const linesOf = (frame: Frame) => textOf(frame);
const text = (frame: Frame) => Array.join(textOf(frame), "\n");
const bottom = (frame: Frame) => Option.getOrThrow(Array.last(textOf(frame)));
/** The IDs of the rows drawn in the left pane, in order. */
const idsIn = (frame: Frame) =>
  Array.getSomes(
    Array.map(linesOf(frame), (line) =>
      Option.flatMapNullishOr(
        Option.fromNullOr(/^[> ] [^○◐⚑✕✓⇡]*[○◐⚑✕✓⇡] (t\d+) /u.exec(line)),
        (match) => match[1],
      ),
    ),
  );
const markedIn = (frame: Frame) => Array.findFirst(linesOf(frame), String.startsWith("> "));

it.effect("moves the selection marker with Up, Down, j and k", () =>
  Effect.gen(function* () {
    const first = yield* drawn(start);
    const down = yield* drawn(after(start, "down"));
    const moved = yield* drawn(after(start, { char: "j" }, { char: "j" }, { char: "k" }));
    expect(markedIn(down)).not.toEqual(markedIn(first));
    expect(markedIn(moved)).toEqual(markedIn(down));
    const downUp = yield* drawn(after(start, "down", "up"));
    const jk = yield* drawn(after(start, { char: "j" }, { char: "k" }));
    expect(downUp).toEqual(first);
    expect(jk).toEqual(first);
    expect(Option.isSome(markedIn(first))).toBe(true);
  }),
);

it.effect("opens the selected task full width on Enter and goes back on Escape", () =>
  Effect.gen(function* () {
    const tree = yield* drawn(start);
    expect(text(tree)).toContain("Stacks");
    const opened = after(start, "enter");
    expect(opened.screen).toBe("task");
    const task = yield* drawn(opened);
    expect(text(task)).toContain("Branch");
    expect(text(task)).not.toContain("Stacks");
    expect(bottom(task)).toContain("Up/Down/j/k: scroll");
    const back = after(opened, "escape");
    expect(back.screen).toBe("tree");
    const frame3 = yield* drawn(back);
    expect(frame3).toEqual(tree);
  }),
);

it.effect("scrolls the detail in the task screen instead of moving the selection", () =>
  Effect.gen(function* () {
    const opened = after(start, "enter");
    const scrolled = after(opened, "down", { char: "j" });
    expect(scrolled.maybeSelected).toEqual(opened.maybeSelected);
    expect(scrolled.detailScroll).toBeGreaterThan(0);
    expect(after(scrolled, "up", { char: "k" }).detailScroll).toBe(0);
    const frame4 = yield* drawn(scrolled);
    const frame5 = yield* drawn(opened);
    expect(textOf(frame4)).not.toEqual(textOf(frame5));
  }),
);

// A frame of every row takes tens of milliseconds, so three rows stand for the list: first, middle, last.
it.effect("narrows the rows as each character of a task ID arrives", () =>
  Effect.forEach([0, Math.floor(rowCount / 2), rowCount - 1], (index) =>
    Effect.gen(function* () {
      const id = Option.getOrThrow(
        Option.map(Array.get(rowsOf(repoTrace, fresh), index), (row) => row.task.id),
      );
      const typing = after(start, { char: "/" });
      expect(typing.filter.isEditing).toBe(true);
      const states = Array.scan(chars(id), typing, (model, key) => after(model, key));
      yield* Effect.forEach(states, (model) =>
        Effect.gen(function* () {
          const needle = String.toLowerCase(model.filter.text);
          const frame = yield* drawn(model);
          const shown = idsIn(frame);
          const expected = Array.map(rowsOf(repoTrace, model.filter), (row) => row.task.id);
          expect(Array.length(shown)).toBeGreaterThan(0);
          expect(shown).toEqual(expected);
          expect(Array.length(shown)).toBeLessThanOrEqual(rowCount);
          expect(text(frame)).toContain(`Filter: ${model.filter.text}_`);
          expect(String.isEmpty(needle) || Array.contains(shown, id)).toBe(true);
        }),
      );
      const typed = Option.getOrThrow(Array.last(states));
      const frame6 = yield* drawn(typed);
      expect(Array.length(idsIn(frame6))).toBeLessThan(rowCount);
      // Enter keeps the filter and stops editing; Backspace undid the last character.
      const kept = after(typed, "enter");
      expect(kept.filter).toEqual(Struct.assign(typed.filter, { isEditing: false }));
      expect(after(typed, "backspace").filter.text).toBe(String.slice(0, -1)(id));
      // Escape while editing clears the filter and stops editing.
      const cleared = after(typed, "escape");
      expect(cleared.filter).toEqual(fresh);
      const frame7 = yield* drawn(cleared);
      const frame8 = yield* drawn(start);
      expect(idsIn(frame7)).toEqual(idsIn(frame8));
    }),
  ),
);

it.effect("clears a kept filter with Escape, then closes nothing more", () =>
  Effect.gen(function* () {
    const kept = after(start, { char: "/" }, ...chars("t1"), "enter");
    expect(kept.filter.text).toBe("t1");
    const cleared = after(kept, "escape");
    expect(cleared.filter).toEqual(fresh);
    const frame9 = yield* drawn(cleared);
    const frame10 = yield* drawn(start);
    expect(frame9).toEqual(frame10);
  }),
);

it.effect("cycles the status filter through every status and back to all", () =>
  Effect.gen(function* () {
    const frame11 = yield* drawn(start);
    expect(text(frame11)).not.toContain("status:");
    const states = Array.scan(
      Array.makeBy(Array.length(TaskStatus.literals) + 1, () => "f" as const),
      start,
      (model, key) => after(model, { char: key }),
    );
    yield* Effect.forEach(
      Array.zip(states, Array.prepend(Array.map(TaskStatus.literals, Option.some), Option.none())),
      ([model, status]) =>
        Effect.gen(function* () {
          expect(model.filter.maybeStatus).toEqual(status);
          const frame = yield* drawn(model);
          Option.match(status, {
            onNone: () => expect(text(frame)).not.toContain("status:"),
            onSome: (each) => expect(text(frame)).toContain(`status: ${statusWords[each]}`),
          });
        }),
    );
    expect(Option.getOrThrow(Array.last(states)).filter.maybeStatus).toEqual(Option.none());
    // Every row shown while a status is picked has that status.
    const pending = after(start, { char: "f" });
    expect(
      Array.every(rowsOf(repoTrace, pending.filter), (row) => row.task.status === "pending"),
    ).toBe(true);
  }),
);

it.effect("shows the key list on ? and hides it on ? or Escape", () =>
  Effect.gen(function* () {
    const closed = yield* drawn(start);
    const shown = after(start, { char: "?" });
    expect(shown.isShowingHelp).toBe(true);
    const open = yield* drawn(shown);
    expect(text(open)).toContain("Shows or hides this list");
    expect(text(closed)).not.toContain("Shows or hides this list");
    const frame12 = yield* drawn(after(shown, { char: "?" }));
    expect(frame12).toEqual(closed);
    const frame13 = yield* drawn(after(shown, "escape"));
    expect(frame13).toEqual(closed);
  }),
);

it.effect("draws on the bottom line the keys that apply now", () =>
  Effect.gen(function* () {
    const states = [
      start,
      after(start, "enter"),
      after(start, { char: "/" }),
      after(start, { char: "/" }, ...chars("zzzz"), "enter"),
    ];
    yield* Effect.forEach(states, (model) =>
      Effect.gen(function* () {
        const frame14 = yield* drawn(model);
        const line = bottom(frame14);
        Array.forEach(keysFor(model), ({ label, name }) => {
          expect(line).toContain(`${name}: ${label}`);
        });
      }),
    );
    const frame15 = yield* drawn(start);
    expect(bottom(frame15)).toContain("Enter: open");
    const frame16 = yield* drawn(states[3] ?? start);
    expect(bottom(frame16)).not.toContain("Enter: open");
    const frame17 = yield* drawn(states[3] ?? start);
    expect(bottom(frame17)).not.toContain("o: viewer");
  }),
);

it.effect("asks whether the server answers on o, then opens the viewer or shows the link", () =>
  Effect.gen(function* () {
    const id = TaskId.make(
      Option.getOrThrow(
        Option.flatMap(start.maybeSelected, (key) => Array.get(String.split(key, ":"), 1)),
      ),
    );
    const [asked, commands] = update(start, Message.cases.PressedKey.make({ key: { char: "o" } }));
    expect(commands).toEqual([
      { _tag: "CheckServe", feature: repoTrace.feature, taskId: id, url: "http://localhost:4310" },
    ]);
    expect(asked).toEqual(start);
    // The selection moves on before the server answers; the link is still the task o was pressed on.
    const [moved] = run(asked, pressing("down", "down"));
    expect(moved.maybeSelected).not.toEqual(start.maybeSelected);
    const [serving, open] = update(
      moved,
      Message.cases.CheckedServe.make({ isServing: true, taskId: id }),
    );
    expect(open).toEqual([
      { _tag: "OpenUrl", taskId: id, url: `http://localhost:4310/task/${id}` },
    ]);
    const frame18 = yield* drawn(serving);
    expect(text(frame18)).toContain(`Opened ${id} in the viewer`);
    const [silent, none] = update(
      moved,
      Message.cases.CheckedServe.make({ isServing: false, taskId: id }),
    );
    expect(none).toEqual([]);
    const frame19 = yield* drawn(silent);
    expect(text(frame19)).toContain(`http://localhost:4310/task/${id}`);
  }),
);

it("quits on q and on Ctrl-C", () => {
  expect(update(start, Message.cases.PressedKey.make({ key: { char: "q" } }))[1]).toEqual([
    { _tag: "Quit" },
  ]);
  expect(update(start, Message.cases.PressedKey.make({ key: "ctrl-c" }))[1]).toEqual([
    { _tag: "Quit" },
  ]);
  const editing = after(start, { char: "/" });
  expect(update(editing, Message.cases.PressedKey.make({ key: "ctrl-c" }))[1]).toEqual([
    { _tag: "Quit" },
  ]);
});

it.effect(
  "ignores o and Enter when the filter matches nothing, and Escape in the tree with no filter",
  () =>
    Effect.gen(function* () {
      const none = after(start, { char: "/" }, ...chars("zzzzzz"), "enter");
      expect(Array.length(rowsOf(repoTrace, none.filter))).toBe(0);
      expect(Option.isNone(none.maybeSelected)).toBe(true);
      const frame = yield* drawn(none);
      const cases: ReadonlyArray<readonly [WatchModel, Key]> = [
        [none, { char: "o" }],
        [none, "enter"],
        [start, "escape"],
      ];
      yield* Effect.forEach(cases, ([model, key]) =>
        Effect.gen(function* () {
          const before = yield* drawn(model);
          const [next, commands] = update(model, Message.cases.PressedKey.make({ key }));
          expect(next).toEqual(model);
          expect(commands).toEqual([]);
          const frame20 = yield* drawn(next);
          expect(frame20).toEqual(before);
        }),
      );
      const frame21 = yield* drawn(none);
      expect(frame).toEqual(frame21);
    }),
);

it("takes q, f, o, j and k as text while editing, and still moves with Up and Down", () => {
  const editing = after(start, { char: "/" });
  const typed = run(editing, pressing(...chars("qfojk")));
  expect(typed[0].filter.text).toBe("qfojk");
  expect(typed[1]).toEqual([]);
  expect(Option.isNone(typed[0].filter.maybeStatus)).toBe(true);
  const moved = after(editing, "down");
  expect(moved.maybeSelected).not.toEqual(editing.maybeSelected);
  expect(moved.filter.isEditing).toBe(true);
});

it.prop("changes nothing for a key the key list does not name", [Key], ([key]) => {
  const models = [
    start,
    after(start, "enter"),
    after(start, { char: "/" }),
    after(start, { char: "?" }),
  ];
  Array.forEach(models, (model) => {
    if (!Array.some(keysFor(model), (binding) => binding.accepts(key))) {
      expect(update(model, Message.cases.PressedKey.make({ key }))).toEqual([model, []]);
    }
  });
});

it("lists no row keys before any trace arrives", () => {
  const empty = initialModel({ color: true, unicode: true, ...size, now });
  const names = Array.map(keysFor(empty), ({ name }) => name);
  expect(names).not.toContain("Up/Down/j/k");
  expect(names).not.toContain("Enter");
  expect(update(empty, Message.cases.PressedKey.make({ key: "down" }))).toEqual([empty, []]);
});

it.effect("keeps every key that applies on the bottom lines of an 80 column terminal", () =>
  Effect.gen(function* () {
    const narrow = Struct.assign(start, { size: { columns: 80, rows: 30 } });
    const states = [
      narrow,
      after(narrow, { char: "/" }),
      after(narrow, { char: "/" }, ...chars("t1"), "enter"),
    ];
    yield* Effect.forEach(states, (model) =>
      Effect.gen(function* () {
        const frame = yield* drawn(model);
        const lines = Array.join(Array.takeRight(textOf(frame), 3), " ");
        Array.forEach(keysFor(model), ({ label, name }) => {
          expect(lines).toContain(`${name}: ${label}`);
        });
      }),
    );
  }),
);

it.effect("shows the key list and the filter being typed before the first trace arrives", () =>
  Effect.gen(function* () {
    const empty = initialModel({ color: true, unicode: true, ...size, now });
    const helped = after(empty, { char: "?" });
    const helpFrame = yield* drawn(helped);
    expect(text(helpFrame)).toContain("Shows or hides this list");
    const typed = after(empty, { char: "/" }, ...chars("ab"));
    const typedFrame = yield* drawn(typed);
    expect(text(typedFrame)).toContain("Filter: ab_");
  }),
);

it("starts the detail at its top again when Escape returns to the tree", () => {
  const scrolled = after(after(start, "enter"), "down", "down");
  expect(scrolled.detailScroll).toBeGreaterThan(0);
  expect(after(scrolled, "escape").detailScroll).toBe(0);
});

it("erases a whole character at a time with Backspace", () => {
  const typed = after(start, { char: "/" }, { char: "a" }, { char: "e\u{301}" });
  expect(after(typed, "backspace").filter.text).toBe("a");
  expect(after(after(typed, "backspace"), "backspace", "backspace").filter.text).toBe("");
});
