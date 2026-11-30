import { Effect, Option, Ref } from "effect";
import type { Frame } from "./frame.ts";

export interface Screen {
  readonly draw: (frame: Frame) => Effect.Effect<void>;
  readonly leave: Effect.Effect<void>;
}

export const memoryScreen = Effect.gen(function* () {
  const last = yield* Ref.make(Option.none<Frame>());
  return {
    draw: (frame: Frame) => Ref.set(last, Option.some(frame)),
    last: Ref.get(last),
    leave: Effect.void,
  } satisfies Screen & { readonly last: Effect.Effect<Option.Option<Frame>> };
});
