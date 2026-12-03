import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Cause,
  ConfigProvider,
  Effect,
  Exit,
  FileSystem,
  Fiber,
  Layer,
  Option,
  Path,
  Predicate,
  Result,
  Schedule,
  Sink,
  Stream,
  String,
  Struct,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { Trace } from "@prddd/contract";

import { Git } from "../../src/git.ts";
import { TraceLoadError, traceStream } from "../../src/trace-stream.ts";
import { restore } from "../../src/watch/ansi.ts";
import { textOf } from "../../src/watch/frame.ts";
import type { Frame } from "../../src/watch/frame.ts";
import type { WatchModel } from "../../src/watch/model.ts";
import { readOnly } from "../../src/watch/read-only.ts";
import { keyOf, watchSession } from "../../src/watch/terminal.ts";
import { view } from "../../src/watch/view.ts";
import { repoTrace } from "../fixtures/watch/traces.ts";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** A terminal that keeps a log of everything done to it, and counts the listeners left on it. */
const fakeTerminal = (columns = 100, rows = 30) => {
  const log: Array<string> = [];
  const writes: Array<string> = [];
  const input = Object.assign(new Readable({ read: () => undefined }), {
    setRawMode: (mode: boolean) => {
      log.push(`raw ${mode}`);
    },
  });
  const output = Object.assign(new EventEmitter(), {
    columns,
    hasColors: () => true,
    rows,
    write: (text: string) => {
      writes.push(text);
      log.push(text === restore ? "restore" : "write");
    },
  });
  const process = new EventEmitter();
  return {
    input,
    listeners: () => ({
      data: input.listenerCount("data"),
      exit: process.listenerCount("exit"),
      keypress: input.listenerCount("keypress"),
      newListener: input.listenerCount("newListener"),
      resize: output.listenerCount("resize"),
      signals: Array.map(SIGNALS, (signal) => process.listenerCount(signal)),
    }),
    log,
    output,
    press: (text: string, name = text) => input.emit("keypress", text, { name, sequence: text }),
    process,
    writes,
  };
};
type FakeTerminal = ReturnType<typeof fakeTerminal>;

/** Waits for something a fiber of the session does, which no event of the test marks. */
const until = (check: () => boolean) =>
  Effect.sync(check).pipe(
    Effect.repeat({ schedule: Schedule.spaced("5 millis"), until: Predicate.isTruthy }),
    Effect.timeout("10 seconds"),
  );

const scripted = (...traces: ReadonlyArray<Trace>) =>
  Stream.concat(
    Stream.fromIterable(Array.map(traces, (trace) => Result.succeed(trace))),
    Stream.never,
  );

const environment = (variables: Record<string, string>) =>
  Layer.mergeAll(
    FetchHttpClient.layer,
    NodeServices.layer,
    ConfigProvider.layer(ConfigProvider.fromUnknown(variables)),
  );

/** The session on the fake terminal, run in a fiber of its own the way the command runs it. */
const start = <E extends { readonly message: string }, R>(
  terminal: FakeTerminal,
  traces: Stream.Stream<Result.Result<Trace, TraceLoadError>, E, R>,
  options: {
    readonly env?: Record<string, string>;
    readonly fs?: FileSystem.FileSystem;
    readonly http?: HttpClient.HttpClient;
    readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly view?: (model: WatchModel) => Frame;
  } = {},
) =>
  Effect.forkChild(
    watchSession({
      input: terminal.input,
      output: terminal.output,
      platform: "linux",
      process: terminal.process,
      traces,
      ...(options.view === undefined ? {} : { view: options.view }),
    }).pipe(
      Effect.scoped,
      // Closer than the environment, whose NodeServices would otherwise provide the real one.
      options.fs === undefined
        ? Effect.map((value) => value)
        : Effect.provideService(FileSystem.FileSystem, options.fs),
      options.http === undefined
        ? Effect.map((value) => value)
        : Effect.provideService(HttpClient.HttpClient, options.http),
      options.spawner === undefined
        ? Effect.map((value) => value)
        : Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, options.spawner),
      Effect.provide(environment({ LANG: "en_US.UTF-8", ...options.env })),
    ),
  );

const entered = (terminal: FakeTerminal) => () =>
  Array.some(terminal.writes, String.includes("\x1b[?1049h"));

/** A repository with the least a trace needs, and a file system that counts the watchers it has open. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const dir = path.join(root, ".cairn");
  yield* fs.makeDirectory(dir);
  yield* fs.writeFileString(path.join(dir, "prd.md"), "# PRD {#prd.product}");
  yield* fs.writeFileString(path.join(dir, "spec.md"), "# Spec {#spec.spec}");
  yield* fs.writeFileString(
    path.join(dir, "manifest.json"),
    '{"version":1,"feature":"product","baseBranch":"main","tasks":[{"branch":"plan/01-one","commits":[],"dependsOn":[],"files":[],"humanGate":{"required":false,"reasons":[]},"id":"t1","model":"sonnet","parent":null,"prdSections":["prd.product"],"reasoning":"high","sessions":[],"specSections":["spec.spec"],"status":"pending","title":"One","worktree":null}]}',
  );
  const open = { opened: 0, watchers: 0 };
  const observed = Struct.assign(fs, {
    watch: (target: string) =>
      Stream.suspend(() => {
        open.watchers += 1;
        open.opened += 1;
        return fs.watch(target).pipe(
          Stream.ensuring(
            Effect.sync(() => {
              open.watchers -= 1;
            }),
          ),
        );
      }),
  });
  return { fs, open, path, readable: readOnly(observed), root };
});

/** What a session that ended leaves behind, whichever way it ended. */
const leftClean = (terminal: FakeTerminal) => {
  expect(Array.last(terminal.writes)).toStrictEqual(Option.some(restore));
  expect(Array.last(Array.filter(terminal.log, String.startsWith("raw ")))).toStrictEqual(
    Option.some("raw false"),
  );
  // The screen is left before raw mode is turned off.
  const at = (entry: string) =>
    Option.getOrThrow(Array.findLastIndex(terminal.log, (each) => each === entry));
  expect(at("restore")).toBeLessThan(at("raw false"));
  expect(terminal.listeners()).toStrictEqual({
    data: 0,
    exit: 0,
    keypress: 0,
    newListener: 0,
    resize: 0,
    signals: [0, 0, 0],
  });
};

// One keypress listener, and the one data listener the keypress decoder puts on the stream.
const open = { data: 1, exit: 1, keypress: 1, newListener: 0, resize: 1, signals: [1, 1, 1] };

const quitWith = (name: string, leave: (terminal: FakeTerminal) => void) =>
  it.live(
    `leaves by ${name}: restores the terminal, removes its listeners and closes its watchers`,
    () =>
      Effect.gen(function* () {
        const { open: files, readable, root } = yield* repository;
        const terminal = fakeTerminal();
        const session = yield* start(terminal, traceStream(root), { fs: readable }).pipe(
          Effect.provide(Git.memory()),
        );
        yield* until(() => entered(terminal)() && files.opened > 0);
        expect(terminal.listeners()).toStrictEqual(open);
        expect(Array.last(Array.filter(terminal.log, String.startsWith("raw ")))).toStrictEqual(
          Option.some("raw true"),
        );
        leave(terminal);
        const exit = yield* Fiber.await(session);
        expect(
          Exit.isSuccess(exit) || (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)),
        ).toBe(true);
        leftClean(terminal);
        expect(files.watchers).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

quitWith("q", (terminal) => terminal.press("q"));
quitWith("Ctrl-C", (terminal) =>
  terminal.input.emit("keypress", "\x03", { ctrl: true, name: "c" }),
);
Array.forEach(SIGNALS, (signal) => quitWith(signal, (terminal) => terminal.process.emit(signal)));

/** Draws the first frame, before any trace; the first trace makes view throw. */
const broken = (model: WatchModel): Frame =>
  Option.isSome(model.maybeTrace) ? explode(model) : view(model);

const explode = (_model: WatchModel): Frame => {
  throw new Error("the view broke");
};

it.live(
  "leaves by a defect thrown from view, with the terminal restored before it is reported",
  () =>
    Effect.gen(function* () {
      const { open: files, readable, root } = yield* repository;
      const terminal = fakeTerminal();
      const session = yield* start(terminal, traceStream(root), {
        fs: readable,
        view: broken,
      }).pipe(Effect.provide(Git.memory()));
      const exit = yield* Fiber.await(session);
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      leftClean(terminal);
      expect(files.watchers).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("leaves by a defect in the trace stream the same way", () =>
  Effect.gen(function* () {
    const terminal = fakeTerminal();
    const session = yield* start(terminal, Stream.die(new Error("the stream broke")));
    const exit = yield* Fiber.await(session);
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    leftClean(terminal);
  }).pipe(Effect.scoped),
);

it.live(
  "runs a whole session of keys and traces on the read-only file system without a defect",
  () =>
    Effect.gen(function* () {
      const { fs, open: files, path, readable, root } = yield* repository;
      const terminal = fakeTerminal();
      const frames: Array<ReadonlyArray<string>> = [];
      const recording = (model: WatchModel) => {
        const frame = view(model);
        frames.push(textOf(frame));
        return frame;
      };
      const session = yield* start(terminal, traceStream(root), {
        fs: readable,
        view: recording,
      }).pipe(Effect.provide(Git.memory()));
      const shows = (text: string) => () => Array.some(frames, Array.some(String.includes(text)));
      yield* until(() => entered(terminal)() && shows("t1")() && files.opened > 0);
      // A line appended to events.jsonl changes the tree without a key press.
      expect(shows("running")()).toBe(false);
      yield* fs.writeFileString(
        path.join(root, ".cairn", "events.jsonl"),
        '{"ts":"2026-11-29T12:00:00.000Z","taskId":"t1","status":"running"}\n',
        { flag: "a" },
      );
      yield* until(shows("running"));
      Array.forEach(
        [
          ["down", "down"],
          ["\r", "return"],
          ["\x1b", "escape"],
          ["/", "/"],
          ["o", "o"],
          ["\x7f", "backspace"],
          ["\x1b", "escape"],
          ["f", "f"],
          ["?", "?"],
          ["x", "x"],
          ["q", "q"],
        ] as const,
        ([text, name]) => terminal.press(text, name),
      );
      const exit = yield* Fiber.await(session);
      expect(Exit.isSuccess(exit)).toBe(true);
      leftClean(terminal);
      expect(files.watchers).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// Colour and the glyphs of the screen come from the environment the command runs in.
const ESC = "\x1b";
const colour = new RegExp(`${ESC}\\[(?:\\d+;)*(?:3[0-7]|9[0-7])(?:;\\d+)*m`, "u");
const escapes = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, "gu");

const written = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const terminal = fakeTerminal();
    const session = yield* start(terminal, scripted(repoTrace), { env });
    yield* until(() => Array.some(terminal.writes, String.includes("Redact")));
    terminal.press("q");
    yield* Fiber.join(session);
    return Array.join(terminal.writes, "");
  }).pipe(Effect.scoped);

it.live("writes no colour code with NO_COLOR set, and some without it", () =>
  Effect.gen(function* () {
    const plain = yield* written({ NO_COLOR: "1" });
    const coloured = yield* written({});
    expect(colour.test(plain)).toBe(false);
    expect(colour.test(coloured)).toBe(true);
  }),
);

it.live("uses only ASCII under LANG=C, and the Unicode symbols under a UTF-8 locale", () =>
  Effect.gen(function* () {
    const ascii = yield* written({ LANG: "C" });
    const unicode = yield* written({ LANG: "en_US.UTF-8" });
    expect(String.replaceAll(escapes, "")(ascii)).toMatch(/^\p{ASCII}*$/u);
    expect(String.replaceAll(escapes, "")(unicode)).not.toMatch(/^\p{ASCII}*$/u);
  }),
);

it.live("redraws at the new size when the terminal resizes", () =>
  Effect.gen(function* () {
    const terminal = fakeTerminal(100, 30);
    const sizes: Array<readonly [number, number]> = [];
    const recording = (model: WatchModel) => {
      const frame = view(model);
      sizes.push([frame.columns, frame.rows]);
      return frame;
    };
    const session = yield* start(terminal, scripted(repoTrace), { view: recording });
    yield* until(() => entered(terminal)() && Array.isReadonlyArrayNonEmpty(sizes));
    const before = terminal.writes.length;
    terminal.output.columns = 60;
    terminal.output.rows = 20;
    terminal.output.emit("resize");
    yield* until(() => Array.some(sizes, ([columns, rows]) => columns === 60 && rows === 20));
    expect(Array.last(sizes)).toStrictEqual(Option.some([60, 20]));
    // The whole screen is drawn again, down to the new last row.
    expect(Array.join(Array.drop(terminal.writes, before), "")).toContain("\x1b[20;1H");
    terminal.press("q");
    yield* Fiber.join(session);
  }).pipe(Effect.scoped),
);

it.live("draws and reads keys while prd serve has not answered", () =>
  Effect.gen(function* () {
    const terminal = fakeTerminal();
    const asking = { isWaiting: false };
    // prd serve that never answers: the check waits until its timeout interrupts it.
    const silent = HttpClient.make(() =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          asking.isWaiting = true;
        }),
        () => Effect.never,
        () =>
          Effect.sync(() => {
            asking.isWaiting = false;
          }),
      ),
    );
    const helped = { isDrawn: false, isDrawnWhileWaiting: false };
    const recording = (model: WatchModel) => {
      if (model.isShowingHelp) {
        helped.isDrawn = true;
        helped.isDrawnWhileWaiting ||= asking.isWaiting;
      }
      return view(model);
    };
    const session = yield* start(terminal, scripted(repoTrace), { http: silent, view: recording });
    yield* until(() => Array.some(terminal.writes, String.includes("Redact")));
    terminal.press("down", "down");
    terminal.press("o");
    yield* until(() => asking.isWaiting);
    terminal.press("?");
    yield* until(() => helped.isDrawn);
    expect(helped.isDrawnWhileWaiting).toBe(true);
    terminal.press("q");
    yield* Fiber.join(session);
    leftClean(terminal);
  }).pipe(Effect.scoped),
);

/** A server on the viewer's port that answers `/api/trace` with `body`. */
const servingWith = (body: () => Response) =>
  HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, body())));

/** This checkout's trace, as `prd serve` for it answers. */
const thisCheckout = () =>
  Response.json({
    feature: repoTrace.feature,
    tasks: Array.map(repoTrace.tasks, (task) => ({ id: task.id })),
  });

/** An opener that waits for the browser to close, as xdg-open can, and records what is done to it. */
const waitingOpener = () => {
  const opener = { isUnreferenced: false, isWaitStopped: false, spawned: 0 };
  const spawner = ChildProcessSpawner.make(() =>
    Effect.sync(() => {
      opener.spawned += 1;
      return ChildProcessSpawner.makeHandle({
        all: Stream.empty,
        exitCode: Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              opener.isWaitStopped = true;
            }),
          ),
        ),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        pid: ChildProcessSpawner.ProcessId(1),
        stderr: Stream.empty,
        stdin: Sink.drain,
        stdout: Stream.empty,
        unref: Effect.sync(() => {
          opener.isUnreferenced = true;
          return Effect.void;
        }),
      });
    }),
  );
  return { opener, spawner };
};

it.live("lets go of a browser opener that is still running, and stops waiting for it on q", () =>
  Effect.gen(function* () {
    const terminal = fakeTerminal();
    const { opener, spawner } = waitingOpener();
    const session = yield* start(terminal, scripted(repoTrace), {
      http: servingWith(thisCheckout),
      spawner,
    });
    yield* until(() => Array.some(terminal.writes, String.includes("Redact")));
    terminal.press("o");
    yield* until(() => opener.isUnreferenced);
    expect(opener.isWaitStopped).toBe(false);
    terminal.press("q");
    yield* Fiber.join(session);
    expect(opener.isWaitStopped).toBe(true);
    leftClean(terminal);
  }).pipe(Effect.scoped),
);

it.live(
  "shows the link, and opens nothing, when the server on the port is not this checkout's",
  () =>
    Effect.forEach(
      [
        () =>
          Response.json({
            feature: "another-project",
            tasks: Array.map(repoTrace.tasks, (task) => ({ id: task.id })),
          }),
        // This project's feature, but a trace without the selected task: another checkout's, older.
        () => Response.json({ feature: repoTrace.feature, tasks: [] }),
        () => new Response("<html>not a trace</html>"),
      ],
      (body) =>
        Effect.gen(function* () {
          const terminal = fakeTerminal();
          const { opener, spawner } = waitingOpener();
          const notices: Array<string> = [];
          const recording = (model: WatchModel) => {
            Option.map(model.maybeNotice, (notice) => notices.push(notice));
            return view(model);
          };
          const session = yield* start(terminal, scripted(repoTrace), {
            http: servingWith(body),
            spawner,
            view: recording,
          });
          yield* until(() => Array.some(terminal.writes, String.includes("Redact")));
          terminal.press("o");
          yield* until(() => Array.isReadonlyArrayNonEmpty(notices));
          expect(Array.last(notices)).toStrictEqual(
            Option.some(expect.stringMatching(/^http:\/\/localhost:4310\/task\//u)),
          );
          expect(opener.spawned).toBe(0);
          terminal.press("q");
          yield* Fiber.join(session);
        }).pipe(Effect.scoped),
      { discard: true },
    ),
);

it.live(
  "writes the restore sequence by itself when the process exits with the scope still open",
  () =>
    Effect.gen(function* () {
      const terminal = fakeTerminal();
      const session = yield* start(terminal, scripted(repoTrace));
      yield* until(entered(terminal));
      expect(terminal.listeners().exit).toBe(1);
      terminal.process.emit("exit");
      expect(Array.last(terminal.writes)).toStrictEqual(Option.some(restore));
      expect(Array.last(Array.filter(terminal.log, String.startsWith("raw ")))).toStrictEqual(
        Option.some("raw false"),
      );
      terminal.press("q");
      yield* Fiber.join(session);
      expect(terminal.listeners().exit).toBe(0);
    }).pipe(Effect.scoped),
);

it("reads a keypress as the key the view knows, and ignores the rest", () => {
  expect(
    Array.map(
      [
        ["q", { name: "q", sequence: "q" }],
        ["\x03", { ctrl: true, name: "c" }],
        ["", { name: "up" }],
        ["", { name: "down" }],
        ["\r", { name: "return" }],
        ["\x1b", { name: "escape" }],
        ["\x7f", { name: "backspace" }],
        ["c", { name: "c" }],
        ["a", { ctrl: true, name: "a" }],
        ["b", { meta: true, name: "b" }],
        ["", { name: "f5" }],
      ] as const,
      ([text, keypress]) => keyOf(text, keypress),
    ),
  ).toStrictEqual([
    Option.some({ char: "q" }),
    Option.some("ctrl-c"),
    Option.some("up"),
    Option.some("down"),
    Option.some("enter"),
    Option.some("escape"),
    Option.some("backspace"),
    Option.some({ char: "c" }),
    Option.none(),
    Option.none(),
    Option.none(),
  ]);
});
