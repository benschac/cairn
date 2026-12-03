import { Cause, Console, Effect, Exit, Layer, Predicate, Runtime, Schema } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import type { ReadStream } from "node:tty";

import { environmentLayer } from "../environment.ts";
import { layer as gitLayer } from "../git-live.ts";
import { MainCheckout } from "../main-checkout.ts";
import { traceStream } from "../trace-stream.ts";
import { ReadOnlyFileSystem } from "../watch/read-only.ts";
import { watchSession } from "../watch/terminal.ts";

/** `prd watch` has no keyboard or no screen to draw on. */
class NotATerminal extends Schema.TaggedError<NotATerminal, { readonly brand: unique symbol }>()(
  "NotATerminal",
  { message: Schema.String },
) {
  // The command prints it on standard error itself.
  override readonly [Runtime.errorReported] = false;
}

/** The view stopped on a defect, printed after the terminal was put back. */
class WatchStopped extends Schema.TaggedError<WatchStopped, { readonly brand: unique symbol }>()(
  "WatchStopped",
  { message: Schema.String },
) {
  override readonly [Runtime.errorReported] = false;
}

export const NOT_A_TERMINAL = "prd watch needs a terminal. For scripts, run prd status --json.";

const isTerminalInput = (stream: NodeJS.ReadStream): stream is ReadStream =>
  stream.isTTY && Predicate.hasProperty(stream, "setRawMode");

/** Writes nothing to standard output, says why on standard error, and exits 1. */
const refused = Effect.gen(function* () {
  yield* Console.error(NOT_A_TERMINAL);
  return yield* new NotATerminal({ message: NOT_A_TERMINAL });
});

const stopped = (cause: Cause.Cause<unknown>) =>
  Effect.gen(function* () {
    const report = Cause.pretty(cause);
    yield* Console.error(report);
    return yield* new WatchStopped({ message: report });
  });

/**
 * What the session's end leaves the command with. A signal interrupts the session, which is a way
 * out, not a fault: its cause goes on unreported. Anything else the session died of is printed.
 */
export const ended = (exit: Exit.Exit<void, unknown>) =>
  Exit.match(exit, {
    onFailure: (cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : stopped(cause),
    onSuccess: () => Effect.void,
  });

export const watchCommand = Command.make("watch", {}, () =>
  Effect.gen(function* () {
    const { stdin, stdout } = process;
    if (!isTerminalInput(stdin) || !stdout.isTTY) return yield* refused;
    const root = yield* (yield* MainCheckout).root;
    // The command reads: its file system refuses every write, and nothing it provides can write.
    // `.env` is read only now, past the refusal, for NO_COLOR, WT_SESSION and the locale.
    const exit = yield* watchSession({
      input: stdin,
      output: stdout,
      platform: process.platform,
      process,
      traces: traceStream(root),
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(ReadOnlyFileSystem, gitLayer(root), FetchHttpClient.layer, environmentLayer),
      ),
      Effect.exit,
    );
    // The Scope has closed, so the terminal is back before anything is printed.
    return yield* ended(exit);
  }),
).pipe(Command.withDescription("Watch the run in the terminal, read-only"));
