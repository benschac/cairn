import { expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { vi } from "vitest";
import { AnsiScreen, ansiScreen } from "../../src/watch/ansi.ts";
import { LastFrame, MemoryScreen, Screen } from "../../src/watch/screen.ts";
import { blank, plain, put, textOf } from "../../src/watch/frame.ts";

it.effect("draws changed cells, suppresses colour, and restores the screen", () =>
  Effect.gen(function* () {
    const writes: string[] = [];
    yield* Effect.scoped(
      Effect.gen(function* () {
        const screen = yield* ansiScreen({ write: (text) => writes.push(text) }, false);
        const frame = blank(4, 1);
        yield* screen.draw(frame);
        const written = writes.length;
        yield* screen.draw(frame);
        expect(writes).toHaveLength(written);
        yield* screen.draw(put(frame, 1, 0, "a", { ...plain, fg: "red" }, 1));
        expect(writes.at(-1)).toBe("\x1b[1;2H\x1b[0ma");
        const symbols = "○◐⚑✕✓⇡";
        yield* screen.draw(put(blank(6, 1), 0, 0, symbols, plain, 6));
        expect(writes.at(-1)).toContain(symbols);
        const divided = put(frame, 1, 0, "│", plain, 1);
        yield* screen.draw(divided);
        yield* screen.draw(put(divided, 0, 0, "界", plain, 1));
        expect(writes.at(-1)).toBe("\x1b[1;1H\x1b[0m?");
      }),
    );
    expect(writes.at(-1)).toBe("\x1b[0m\x1b[?25h\x1b[?1049l");
  }),
);

it("clips at grapheme boundaries and neutralizes terminal control characters", () => {
  expect(textOf(put(blank(3, 1), 0, 0, "e\u0301\x1bxyz", plain, 3))).toEqual(["e\u0301 …"]);
});

it("stops reading a title as soon as the extra grapheme proves it needs clipping", () => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const original = segmenter.segment.bind(segmenter);
  let reads = 0;
  const segment = vi.spyOn(Intl.Segmenter.prototype, "segment").mockImplementation((input) => {
    const segments = original(input);
    const iter = segments[Symbol.iterator]();
    const next = iter.next.bind(iter);
    iter.next = () => {
      reads += 1;
      return next();
    };
    return { containing: segments.containing.bind(segments), [Symbol.iterator]: () => iter };
  });
  try {
    expect(textOf(put(blank(2, 1), 0, 0, "abcdef", plain, 2))).toEqual(["a…"]);
    expect(reads).toBe(3);
  } finally {
    segment.mockRestore();
  }
});

it.effect("draws through the Screen service into the memory screen or the terminal", () =>
  Effect.gen(function* () {
    const frame = put(blank(3, 1), 0, 0, "ok", plain, 3);
    const draw = Effect.gen(function* () {
      const screen = yield* Screen;
      yield* screen.draw(frame);
    });
    const remembered = yield* Effect.gen(function* () {
      yield* draw;
      const last = yield* LastFrame;
      return yield* last.frame;
    }).pipe(Effect.provide(MemoryScreen));
    expect(Option.map(remembered, textOf)).toEqual(Option.some(["ok "]));
    const writes: string[] = [];
    yield* draw.pipe(Effect.provide(AnsiScreen({ write: (text) => writes.push(text) }, false)));
    expect(writes).toEqual([
      "\x1b[?1049h\x1b[?25l",
      "\x1b[1;1H\x1b[0mok ",
      "\x1b[0m\x1b[?25h\x1b[?1049l",
    ]);
  }),
);
