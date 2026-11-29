import { Data, Effect, MutableRef } from "effect";

type Frame = Data.TaggedEnum<{
  Idle: {};
  Scheduled: { readonly cancel: () => void };
  Disposed: {};
}>;
const Frame = Data.taggedEnum<Frame>();

/** Coalesces browser notifications into one callback per frame for the lifetime of the scope. */
export const onAnimationFrame = Effect.fnUntraced(function* (report: () => void) {
  const frame = MutableRef.make<Frame>(Frame.Idle());
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      const previous = MutableRef.get(frame);
      MutableRef.set(frame, Frame.Disposed());
      if (Frame.$is("Scheduled")(previous)) previous.cancel();
    }),
  );
  return () => {
    if (!Frame.$is("Idle")(MutableRef.get(frame))) return;
    const scheduled = Frame.Scheduled({ cancel: () => cancelAnimationFrame(id) });
    MutableRef.set(frame, scheduled);
    const id = requestAnimationFrame(() => {
      if (MutableRef.get(frame) !== scheduled) return;
      MutableRef.set(frame, Frame.Idle());
      report();
    });
  };
});
