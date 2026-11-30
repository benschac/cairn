import { Context, Effect, Layer, Option, Ref } from "effect";
import type { Frame } from "./frame.ts";

/** Where the watch view's frames go: `MemoryScreen` in tests, `AnsiScreen` in a terminal. */
export class Screen extends Context.Service<
  Screen,
  {
    readonly draw: (frame: Frame) => Effect.Effect<void>;
    readonly leave: Effect.Effect<void>;
  }
>()("@prddd/cli/watch/Screen") {}

/** The last frame drawn on the `MemoryScreen`, for a test to read. */
export class LastFrame extends Context.Service<
  LastFrame,
  { readonly frame: Effect.Effect<Option.Option<Frame>> }
>()("@prddd/cli/watch/LastFrame") {}

/** A `Screen` that keeps the last frame, with `LastFrame` to read it. */
export const MemoryScreen = Layer.effectContext(
  Effect.gen(function* () {
    const last = yield* Ref.make(Option.none<Frame>());
    return Context.make(
      Screen,
      Screen.of({ draw: (frame) => Ref.set(last, Option.some(frame)), leave: Effect.void }),
    ).pipe(Context.add(LastFrame, LastFrame.of({ frame: Ref.get(last) })));
  }),
);
