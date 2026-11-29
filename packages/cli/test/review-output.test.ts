import { expect, it } from "@effect/vitest";
import { Console, Effect, Logger, Struct } from "effect";
import { vi } from "vitest";

import { reviewOutput } from "../src/review-output.ts";

it.effect("holds index warnings and planner timings until the review finishes", () =>
  Effect.gen(function* () {
    const printed = vi.fn<(...args: ReadonlyArray<unknown>) => void>();
    const base = yield* Console.Console;
    const terminal = Struct.assign(base, { log: printed, error: printed });
    const output = yield* reviewOutput(false).pipe(
      Effect.provideService(Console.Console, terminal),
    );
    const warning = Console.log("index warning").pipe(
      Effect.provideService(Console.Console, output.console),
    );
    yield* warning;
    yield* Effect.logInfo("planner.index").pipe(
      Effect.provide(Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)])),
      Effect.provideService(Console.Console, output.console),
    );
    expect(printed).not.toHaveBeenCalled();
    yield* output.resume;
    expect(printed.mock.calls).toEqual([
      ["index warning"],
      [expect.stringContaining("planner.index")],
    ]);
    yield* warning;
    yield* output.resume;
    expect(printed).toHaveBeenCalledTimes(3);
    expect(printed).toHaveBeenLastCalledWith("index warning");
  }),
);
