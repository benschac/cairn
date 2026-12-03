import { Slug, TaskId } from "@prddd/contract";
import type { Trace } from "@prddd/contract";
import {
  Array,
  Config,
  DateTime,
  Effect,
  Match,
  Option,
  Predicate,
  Queue,
  Ref,
  Result,
  Schema,
  Stream,
  String,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { emitKeypressEvents } from "node:readline";
import type { Key as Keypress } from "node:readline";

import { TraceLoadError } from "../trace-stream.ts";
import { ansiScreen, restore } from "./ansi.ts";
import type { Frame } from "./frame.ts";
import { Command as Command_ } from "./message.ts";
import type { Command, Key, Message } from "./message.ts";
import { initialModel } from "./model.ts";
import type { WatchModel } from "./model.ts";
import { update } from "./update.ts";
import { view as drawView } from "./view.ts";

/** What the session reads from the terminal's keyboard: Node's `process.stdin` on a terminal. */
export interface TerminalInput extends NodeJS.ReadableStream {
  readonly setRawMode: (mode: boolean) => unknown;
}

/** What the session draws on: Node's `process.stdout` on a terminal. */
export interface TerminalOutput {
  readonly columns: number;
  readonly hasColors: () => boolean;
  readonly off: (event: "resize", listener: () => void) => unknown;
  readonly on: (event: "resize", listener: () => void) => unknown;
  readonly rows: number;
  readonly write: (text: string) => unknown;
}

/** The signals and the exit the session listens for: Node's `process`. */
export interface TerminalProcess {
  readonly off: (event: string, listener: () => void) => unknown;
  readonly on: (event: string, listener: () => void) => unknown;
  readonly once: (event: string, listener: () => void) => unknown;
}

/** How long a frame is: nothing is drawn more than once in this time. */
const FRAME = "16 millis";

/** The signals that end the session as a Ctrl-C does. */
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const utf8 = /utf-?8/iu;

/** The first of these that is set to something, as `locale(7)` reads them. */
const localeOf = Effect.gen(function* () {
  const set = yield* Effect.forEach(["LC_ALL", "LC_CTYPE", "LANG"], (name) =>
    Config.option(Config.String(name)),
  );
  return Option.getOrElse(Array.findFirst(Array.getSomes(set), String.isNonEmpty), () => "");
});

/**
 * Colour is on unless `NO_COLOR` is set to something or the terminal reports no colours. Unicode is
 * on when the locale names UTF-8, or on Windows Terminal, which sets `WT_SESSION`.
 */
export const terminalFacts = (output: Pick<TerminalOutput, "hasColors">, platform: string) =>
  Effect.gen(function* () {
    const noColor = yield* Config.option(Config.String("NO_COLOR"));
    const session = yield* Config.option(Config.String("WT_SESSION"));
    const locale = yield* localeOf;
    return {
      color: !Option.exists(noColor, String.isNonEmpty) && output.hasColors(),
      unicode: utf8.test(locale) || (platform === "win32" && Option.isSome(session)),
    };
  });

/** The key a keypress is, or nothing when the session has no use for it. */
export const keyOf = (
  text: string | undefined,
  keypress: Keypress | undefined,
): Option.Option<Key> => {
  const pressed = Option.fromNullishOr(keypress);
  const isModified = Option.exists(pressed, (each) => each.ctrl === true || each.meta === true);
  const named = Option.flatMap(pressed, (each) =>
    Match.value(each.name).pipe(
      Match.when("c", () => (each.ctrl === true ? Option.some<Key>("ctrl-c") : Option.none())),
      Match.whenOr("up", "down", "escape", "backspace", (name) => Option.some<Key>(name)),
      Match.whenOr("return", "enter", () => Option.some<Key>("enter")),
      Match.orElse(() => Option.none<Key>()),
    ),
  );
  return Option.orElse(named, () =>
    isModified
      ? Option.none()
      : Option.map(Option.filter(Option.fromNullishOr(text), String.isNonEmpty), (char): Key => ({
          char,
        })),
  );
};

/** The program that opens a link on each platform, with its arguments. */
const openerOf = (platform: string, url: string): readonly [string, ReadonlyArray<string>] =>
  Match.value(platform).pipe(
    Match.when("darwin", (): readonly [string, ReadonlyArray<string>] => ["open", [url]]),
    Match.when("win32", (): readonly [string, ReadonlyArray<string>] => [
      "cmd",
      ["/c", "start", "", url],
    ]),
    Match.orElse((): readonly [string, ReadonlyArray<string>] => ["xdg-open", [url]]),
  );

/**
 * As much of `/api/trace` as says whose trace it is. The trace names no checkout, so the feature
 * and the task stand for it: another project's `prd serve`, or a page that is no trace, fails.
 */
const ServedTrace = Schema.Struct({
  feature: Slug,
  tasks: Schema.Array(Schema.Struct({ id: TaskId })),
});

/** How long `CheckServe` waits for `prd serve` to answer. */
const SERVE_TIMEOUT = "300 millis";

export interface Session<E extends { readonly message: string }, R> {
  readonly input: TerminalInput;
  readonly output: TerminalOutput;
  readonly platform: string;
  readonly process: TerminalProcess;
  /** The traces to show, as `traceStream` gives them. */
  readonly traces: Stream.Stream<Result.Result<Trace, TraceLoadError>, E, R>;
  /** Draws the model; the command's own is `view`. */
  readonly view?: (model: WatchModel) => Frame;
}

/**
 * Runs `prd watch` on a terminal until `Quit`, a signal or a defect. Everything it takes from the
 * terminal and the process is acquired in the caller's Scope, in an order that makes the Scope
 * close as the spec says: the screen is left and the cursor shown, raw mode turned off, the
 * listeners removed, then the watchers and the tick stopped.
 *
 * A listener only offers a Message to the queue or interrupts this fiber. Every effect runs here,
 * or in a fiber of the Scope, with the services this fiber has.
 */
export const watchSession = <E extends { readonly message: string }, R>(session: Session<E, R>) =>
  Effect.gen(function* () {
    const { input, output, process, traces } = session;
    const draw = Option.getOrElse(Option.fromNullishOr(session.view), () => drawView);
    const facts = yield* terminalFacts(output, session.platform);
    const now = yield* DateTime.now;
    const queue = yield* Queue.unbounded<Message>();
    const main = yield* Effect.fiber;

    // Last resort: when the process exits with the Scope still open, put the terminal back at once.
    const restoreNow = () => {
      input.setRawMode(false);
      output.write(restore);
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => process.once("exit", restoreNow)),
      () => Effect.sync(() => process.off("exit", restoreNow)),
    );

    // A fiber that dies takes the loop with it, since the loop reads this queue.
    const feed = <A, R2>(
      name: string,
      source: Stream.Stream<A, never, R2>,
      toMessage: (a: A) => Message,
    ) =>
      source.pipe(
        Stream.runForEach((value) => Queue.offer(queue, toMessage(value))),
        Effect.catchCause((cause) => Queue.failCause(queue, cause)),
        Effect.withSpan(name),
        Effect.forkScoped,
      );
    // A stream that fails has nothing more to show: the view says why, above its last good trace.
    const stopped = traces.pipe(
      Stream.catch((error) =>
        Stream.make(Result.fail(new TraceLoadError({ message: error.message }))),
      ),
    );
    yield* feed("watch.traces", stopped, (result) =>
      Result.match(result, {
        onFailure: (error): Message => ({ _tag: "FailedTraceLoad", message: error.message }),
        onSuccess: (trace): Message => ({ _tag: "ReceivedTrace", trace }),
      }),
    );
    yield* feed(
      "watch.tick",
      Stream.mapEffect(Stream.tick("1 second"), () => DateTime.now),
      (at) => ({ _tag: "Ticked", now: at }),
    );

    // A signal ends the session as `Quit` does: the Scope closes behind it.
    const interrupt = () => main.interruptUnsafe();
    yield* Effect.acquireRelease(
      Effect.sync(() => Array.forEach(SIGNALS, (signal) => process.on(signal, interrupt))),
      () => Effect.sync(() => Array.forEach(SIGNALS, (signal) => process.off(signal, interrupt))),
    );

    const resized = () =>
      Queue.offerUnsafe(queue, { _tag: "Resized", columns: output.columns, rows: output.rows });
    yield* Effect.acquireRelease(
      Effect.sync(() => output.on("resize", resized)),
      () => Effect.sync(() => output.off("resize", resized)),
    );

    const pressed = (text: string | undefined, keypress: Keypress | undefined) =>
      Option.map(keyOf(text, keypress), (key) =>
        Queue.offerUnsafe(queue, { _tag: "PressedKey", key }),
      );
    // `emitKeypressEvents` puts listeners of its own on the stream. Where the stream had none, the
    // ones it added go back with the rest.
    const decoded = ["data", "newListener"] as const;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const unlistened = Array.filter(decoded, (event) => input.listenerCount(event) === 0);
        emitKeypressEvents(input);
        input.setRawMode(true);
        input.on("keypress", pressed);
        input.resume();
        return unlistened;
      }),
      (unlistened) =>
        Effect.sync(() => {
          input.off("keypress", pressed);
          Array.forEach(unlistened, (event) => input.removeAllListeners(event));
          input.setRawMode(false);
          input.pause();
        }),
    );

    const screen = yield* ansiScreen(output, facts.color);

    /** What a command asks for, each in a fiber of its own: a slow one holds up neither a key nor a frame. */
    const run = (command: Command) =>
      Command_.match(command, {
        CheckServe: ({ feature, taskId, url }) =>
          Effect.gen(function* () {
            const transport = yield* HttpClient.HttpClient;
            const client = HttpClient.filterStatusOk(transport);
            const isServing = yield* client.get(`${url}/api/trace`).pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(ServedTrace)),
              Effect.timeout(SERVE_TIMEOUT),
              Effect.map(
                (served) =>
                  served.feature === feature &&
                  Array.some(served.tasks, (task) => task.id === taskId),
              ),
              Effect.orElseSucceed(() => false),
              Effect.scoped,
            );
            yield* Queue.offer(queue, { _tag: "CheckedServe", isServing, taskId });
          }).pipe(Effect.forkScoped, Effect.asVoid),
        // The opener runs in a fiber of the Scope: a slow one holds up no key, and closing the
        // Scope stops the wait for it. The child is unreferenced first, so it keeps `prd watch`
        // from exiting no longer, and the spawner's finalizer leaves it running: an opener may be
        // the browser itself. If it fails, the notice shows the link.
        OpenUrl: ({ taskId, url }) =>
          Effect.gen(function* () {
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            const [program, args] = openerOf(session.platform, url);
            const child = yield* spawner.spawn(
              ChildProcess.make(program, args, {
                stderr: "ignore",
                stdin: "ignore",
                stdout: "ignore",
              }),
            );
            yield* Effect.asVoid(child.unref);
            const code = yield* child.exitCode;
            return code === 0;
          }).pipe(
            Effect.scoped,
            Effect.orElseSucceed(() => false),
            Effect.flatMap((isOpened) =>
              isOpened
                ? Effect.void
                : Effect.asVoid(
                    Queue.offer(queue, { _tag: "CheckedServe", isServing: false, taskId }),
                  ),
            ),
            Effect.forkScoped,
            Effect.asVoid,
          ),
        Quit: () => Effect.void,
      });

    // The state is replaced each pass, so the loop holds the current model and no earlier one.
    const first = initialModel({
      color: facts.color,
      columns: output.columns,
      now,
      rows: output.rows,
      unicode: facts.unicode,
    });
    const state = yield* Ref.make<readonly [WatchModel, ReadonlyArray<Command>]>([first, []]);
    // Draws the model, starts what the last batch asked for, then reads the next batch. It is
    // done once a batch asks to quit.
    const pass = Effect.gen(function* () {
      const [model, pending] = yield* Ref.get(state);
      yield* screen.draw(draw(model));
      // A key held down asks the same thing again and again; asking it once says as much.
      yield* Effect.forEach(Array.dedupeWith(pending, Schema.toEquivalence(Command_)), run, {
        discard: true,
      });
      yield* Effect.sleep(FRAME);
      const batch = yield* Queue.takeAll(queue);
      const [next, asked] = Array.reduce(
        batch,
        [model, Array.empty<Command>()] as const,
        ([current, all], message) => {
          const [changed, more] = update(current, message);
          return [changed, Array.appendAll(all, more)] as const;
        },
      );
      yield* Ref.set(state, [next, asked]);
      return Array.some(asked, Command_.guards.Quit);
    });
    yield* Effect.repeat(pass, { until: Predicate.isTruthy });
  });
