import { expect, it } from "@effect/vitest";
import { Array, Effect, Option } from "effect";
import { vi } from "vitest";

import { onAnimationFrame } from "../src/animation-frame.ts";

it.effect("coalesces notifications and ignores queued callbacks after disposal", () =>
  Effect.gen(function* () {
    const request = vi.fn<typeof requestAnimationFrame>(() => 0);
    const cancel = vi.fn<typeof cancelAnimationFrame>();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        vi.stubGlobal("requestAnimationFrame", request);
        vi.stubGlobal("cancelAnimationFrame", cancel);
      }),
      () => Effect.sync(() => vi.unstubAllGlobals()),
    );
    const report = vi.fn<() => void>();
    const notify = yield* Effect.scoped(
      Effect.gen(function* () {
        const schedule = yield* onAnimationFrame(report);
        schedule();
        schedule();
        expect(request).toHaveBeenCalledTimes(1);
        const [first] = Option.getOrThrow(Array.get(request.mock.calls, 0));
        report.mockImplementationOnce(schedule);
        first(1);
        expect(report).toHaveBeenCalledTimes(1);
        // The report queued the next frame. A duplicate delivery of the old callback is stale.
        expect(request).toHaveBeenCalledTimes(2);
        first(2);
        expect(report).toHaveBeenCalledTimes(1);
        return schedule;
      }),
    );
    expect(cancel).toHaveBeenCalledExactlyOnceWith(0);
    notify();
    const [cancelled] = Option.getOrThrow(Array.get(request.mock.calls, 1));
    cancelled(3);
    expect(request).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(1);
  }),
);
