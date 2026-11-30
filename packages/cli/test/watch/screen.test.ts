import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { ansiScreen, restore } from "../../src/watch/ansi.ts";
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
      }),
    );
    expect(writes.at(-1)).toBe(restore);
  }),
);

it("clips at grapheme boundaries and neutralizes terminal control characters", () => {
  expect(textOf(put(blank(3, 1), 0, 0, "e\u0301\x1bxyz", plain, 3))).toEqual(["e\u0301 …"]);
});
