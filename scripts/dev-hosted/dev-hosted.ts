// Starts the hosted stack on this machine and prints where to open it:
//
//   pnpm dev:hosted            the Worker through `alchemy dev`, the viewer through Vite
//   pnpm dev:hosted --reset    the same, from an empty data directory
//
// Ctrl-C, SIGTERM and a failure each stop both. `startedStack` is scoped, so closing its scope stops
// the Worker, the viewer and the claim on the data directory. See
// spec.hosted-launch.local-development.pnpm-dev-hosted.

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Array,
  Config,
  Console,
  Deferred,
  Effect,
  Equal,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  PubSub,
  Record,
  Ref,
  Runtime,
  Schedule,
  Schema,
  Stream,
  String,
} from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient } from "effect/http";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createServer, type ListenOptions } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { createFile } from "../../packages/cli/src/atomic-write.ts";
import { callbackOf, readAuth } from "./env-file.ts";
import { type IsFree, localPlanOf, type LocalPorts } from "./plan.ts";
import { HOSTED_DECLARATION, localRunner } from "./runner.ts";
import {
  type Mailbox,
  MailNeverPrinted,
  peopleBlock,
  printedLink,
  recordSeeded,
  seed,
  type Seeded,
  wipedUnlessSeeded,
} from "./seed.ts";

const VIEWER = join(import.meta.dirname, "../../apps/viewer");

/**
 * Where the hosted app's `localSettings` is, as a URL for `import()`. It is loaded by that URL, not
 * imported by name, because the hosted app's modules are typed against the Workers runtime, which
 * the scripts' type check does not have: a named import would pull the whole Worker into it.
 */
const LOCAL_SETTINGS = pathToFileURL(
  join(import.meta.dirname, "../../apps/hosted/src/local-settings.ts"),
).href;

const Settings = Schema.Record(Schema.String, Schema.String);

/** Every setting the declaration reads for a stack answering at `origin`. */
const localSettingsFor = (origin: string, ways: ReadonlyArray<string>) =>
  Effect.tryPromise(() => import(LOCAL_SETTINGS)).pipe(
    Effect.flatMap((loaded: unknown) =>
      Predicate.hasProperty(loaded, "localSettings") && Predicate.isFunction(loaded.localSettings)
        ? Schema.decodeUnknownEffect(Settings)(loaded.localSettings(origin, ways))
        : Effect.die(new Error(`${LOCAL_SETTINGS} exports no localSettings`)),
    ),
    // A missing or changed module is a fault in this repository, not a failure of the command.
    Effect.orDie,
  );

/** How long the address may take to answer, from the start of the viewer. */
const READY_WITHIN = "60 seconds";

/** How many of the children's last lines an error carries. */
const TAIL = 40;

/** How many lines `startedStack` keeps for a caller that asks what was printed so far. */
const KEPT = 5_000;

/** How long a printed mail line may take to appear after the request that causes it. */
const MAIL_WITHIN = "10 seconds";

/** The file in the data directory that says a command is running on it. */
const RUNNING_FILE = "running.json";

/** Who is running on a data directory, and where to open it. */
const Running = Schema.Struct({ pid: Schema.Int, address: Schema.String });

/** A second `pnpm dev:hosted` on a data directory whose first is still alive. */
class AlreadyRunning extends Schema.TaggedError<
  AlreadyRunning,
  { readonly brand: unique symbol }
>()("AlreadyRunning", { pid: Schema.Int, address: Schema.String }) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `prddd hosted is already running here, as process ${this.pid}, at ${this.address}`;
  }
}

/** The Worker or the viewer stopped, before the address answered or after. */
class ChildExited extends Schema.TaggedError<ChildExited, { readonly brand: unique symbol }>()(
  "ChildExited",
  {
    child: Schema.Literals(["worker", "viewer"]),
    output: Schema.Array(Schema.String),
  },
) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `the ${this.child} stopped:\n${Array.join(this.output, "\n")}`;
  }
}

/** `GET /api/me` through the viewer's address did not answer 401 in time. */
class NotReady extends Schema.TaggedError<NotReady, { readonly brand: unique symbol }>()(
  "NotReady",
  { address: Schema.String, output: Schema.Array(Schema.String) },
) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `${this.address}/api/me did not answer 401 within ${READY_WITHIN}. The last lines:\n${Array.join(this.output, "\n")}`;
  }
}

/**
 * The Worker's printed mail, read from the lines the command passes on. A link is looked for only in
 * lines printed after the request that causes it, so a link of an earlier sign-in is never taken.
 */
const mailboxOf = (printed: PubSub.PubSub<string>): Mailbox => ({
  linkAfter: (email, subject, send) =>
    Effect.scoped(
      Effect.gen(function* () {
        const lines = yield* PubSub.subscribe(printed);
        yield* send;
        const found = yield* Stream.fromSubscription(lines).pipe(
          Stream.map((line) => printedLink(line, email, subject)),
          Stream.filter(Option.isSome),
          Stream.runHead,
        );
        return yield* Effect.fromOption(Option.flatten(found));
      }),
    ).pipe(
      Effect.timeoutOrElse({
        duration: MAIL_WITHIN,
        orElse: () => Effect.fail(new MailNeverPrinted({ email, subject })),
      }),
      // The stream ends only with the stack, and no line then is no link.
      Effect.catchTag("NoSuchElementError", () =>
        Effect.fail(new MailNeverPrinted({ email, subject })),
      ),
    ),
});

/** Whether a server can listen with these options: not when something holds the address. */
const canListen = (options: ListenOptions) =>
  Effect.callback<boolean>((resume) => {
    const server = createServer();
    // Only an address this machine has no use for, such as `::1` with no IPv6, is not a taken port.
    // A refusal to listen at all, for permission or any other reason, counts as taken.
    server.once("error", (error) =>
      resume(
        Effect.succeed(
          Predicate.hasProperty(error, "code") &&
            Predicate.isString(error.code) &&
            Array.contains(["EADDRNOTAVAIL", "EAFNOSUPPORT"], error.code),
        ),
      ),
    );
    server.listen(options, () => server.close(() => resume(Effect.succeed(true))));
  });

/**
 * Whether nothing listens on a port, asked by listening on it as the Worker (`localhost`, both
 * families) and anything on every address would. Listening on every address alone is not enough:
 * macOS lets it succeed while a server holds only `::1`, which is where Vite listens.
 */
const portIsFree: IsFree = (port) =>
  Effect.forEach([{ port }, { port, host: "127.0.0.1" }, { port, host: "::1" }], canListen).pipe(
    Effect.map(Array.every(Predicate.isTruthy)),
  );

/** Whether a process exists. A process of another user answers `EPERM` and still exists. */
const isAlive = (pid: number) =>
  Effect.try({
    try: () => process.kill(pid, 0),
    // Failing means no such process, unless it is another user's.
    catch: (error) => Predicate.hasProperty(error, "code") && error.code === "EPERM",
  }).pipe(Effect.as(true), Effect.catch(Effect.succeed));

/** The lines the command prints once the stack answers, and the people to sign in as. */
const addressBlock = (shown: {
  readonly address: string;
  readonly workerAddress: string;
  readonly dataDir: string;
  readonly providers: ReadonlyArray<string>;
  readonly seeded: Seeded;
}) =>
  Array.appendAll(
    Array.appendAll(
      [
        "prddd hosted, running locally",
        `  open     ${shown.address}`,
        `  worker   ${shown.workerAddress}`,
        `  data     ${shown.dataDir}   (pnpm dev:hosted --reset starts from nothing)`,
      ],
      Array.map(
        shown.providers,
        (provider) =>
          `  ${provider}   register the callback ${callbackOf(shown.address, provider)}`,
      ),
    ),
    peopleBlock(shown.seeded),
  );

/** A path as the person reading the output would type it: relative to where they are, when below it. */
const shownPath = (path: Path.Path, target: string) => {
  const relative = path.relative(process.cwd(), target);
  return String.isEmpty(relative) || String.startsWith("..")(relative) ? target : relative;
};

interface StartedStackOptions {
  /** Where the stack keeps its data, and `running.json`. */
  readonly dataDir: string;
  /** The checkout's root, where `apps/hosted/.env.local` is. */
  readonly root: string;
  readonly ports: LocalPorts;
  /** Remove the data directory before starting. */
  readonly reset: boolean;
  /** Called with each line of output once the address has been printed, and with the address lines. */
  readonly onLine?: (line: string) => Effect.Effect<void>;
}

/**
 * Starts the hosted stack on `dataDir` and `ports`: steps 3 to 8 of
 * `spec.hosted-launch.local-development.pnpm-dev-hosted`. It fails with `AlreadyRunning` when a live
 * command holds the data directory, before it changes anything there. Closing the scope stops both
 * children and removes `running.json`.
 *
 * Returns the viewer's address, the Worker's, the lines printed so far (the children's and the
 * address block) and `exited`, which fails when either child stops.
 */
const startedStack = Effect.fn("startedStack")(function* (options: StartedStackOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const http = yield* HttpClient.HttpClient;
  const { dataDir, ports, onLine = () => Effect.void } = options;
  const address = `http://localhost:${ports.web}`;
  const runningFile = path.join(dataDir, RUNNING_FILE);

  yield* fs.makeDirectory(dataDir, { recursive: true });
  // One run per data directory: two processes must not share a database. The claim is created, not
  // replaced, so of two starts at once one gets it and the other is refused, and it is made before
  // anything else so a start during the first's startup is refused too.
  const claim = yield* Schema.encodeEffect(Schema.fromJsonString(Running))({
    pid: process.pid,
    address,
  });
  const claimed: Effect.Effect<
    void,
    AlreadyRunning | PlatformError,
    FileSystem.FileSystem | Path.Path
  > = createFile(runningFile, claim).pipe(
    Effect.catchTag("FileAlreadyExists", () =>
      Effect.gen(function* () {
        const seen = yield* fs.readFileString(runningFile).pipe(Effect.option);
        const holder = Option.flatMap(
          seen,
          Schema.decodeUnknownOption(Schema.fromJsonString(Running)),
        );
        if (Option.isSome(holder) && (yield* isAlive(holder.value.pid)))
          return yield* new AlreadyRunning(holder.value);
        // A claim nobody holds any more, or that cannot be read, is replaced. It is read again just
        // before it is removed, so a start that cleared it first and made its own claim is not
        // cleared in turn.
        const again = yield* fs.readFileString(runningFile).pipe(Effect.option);
        if (Option.isSome(again) && Equal.equals(seen, again))
          yield* fs.remove(runningFile, { force: true });
        return yield* claimed;
      }),
    ),
  );
  yield* claimed;
  // Only this start's own claim is released: a later start may have replaced it.
  yield* Effect.addFinalizer(() =>
    fs.readFileString(runningFile).pipe(
      Effect.filterOrFail((held) => held === claim),
      Effect.andThen(fs.remove(runningFile, { force: true })),
      Effect.ignore,
    ),
  );
  // A reset empties the directory but for the claim just made. So does a directory with no seed
  // record: it holds a first start or a seed that was interrupted.
  const alreadySeeded = yield* wipedUnlessSeeded(dataDir, options.reset);

  const output = yield* Ref.make(Array.empty<string>());
  const printed = yield* PubSub.unbounded<string>();
  const printing = yield* Ref.make(false);
  const tail = Ref.get(output).pipe(Effect.map(Array.takeRight(TAIL)));
  const say = (line: string) =>
    Ref.update(output, (lines) => Array.takeRight(Array.append(lines, line), KEPT)).pipe(
      Effect.andThen(PubSub.publish(printed, line)),
      Effect.andThen(Ref.get(printing)),
      Effect.flatMap((on) => (on ? onLine(line) : Effect.void)),
    );
  const exited = yield* Deferred.make<never, ChildExited>();
  /** Passes a child's lines on, and fails `exited` when its output ends. */
  const watch = (child: ChildExited["child"], lines: Stream.Stream<string, unknown>) =>
    lines.pipe(
      Stream.runForEach((line) => say(`[${child}] ${line}`)),
      Effect.ignore,
      Effect.andThen(tail),
      Effect.flatMap((last) => Deferred.fail(exited, new ChildExited({ child, output: last }))),
      Effect.forkScoped,
    );

  const auth = yield* readAuth(options.root);
  const settings = { ...(yield* localSettingsFor(address, auth.providers)), ...auth.credentials };
  const worker = yield* localRunner({
    declaration: HOSTED_DECLARATION,
    dataDir,
    ports: { worker: ports.worker },
    env: settings,
  });
  yield* watch("worker", worker.lines);

  const inherited = yield* Config.all({
    PATH: Config.option(Config.String("PATH")),
    HOME: Config.option(Config.String("HOME")),
  });
  const viewer = yield* spawner.spawn(
    ChildProcess.make(
      path.join(VIEWER, "node_modules/.bin/vite"),
      ["--mode", "hosted", "--port", `${ports.web}`, "--strictPort", "--host", "localhost"],
      {
        cwd: VIEWER,
        env: {
          ...Record.getSomes(inherited),
          PRDDD_DEV_WORKER: worker.address,
        },
        stdin: "ignore",
        forceKillAfter: "5 seconds",
      },
    ),
  );
  yield* watch("viewer", viewer.all.pipe(Stream.decodeText, Stream.splitLines));

  // Ready when the viewer's address passes `/api/me` on to the Worker and the Worker says nobody is
  // signed in.
  const unauthenticated = http.get(`${address}/api/me`).pipe(
    Effect.map((response) => response.status === 401),
    Effect.orElseSucceed(() => false),
  );
  yield* unauthenticated.pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (ok) => ok }),
    Effect.raceFirst(Deferred.await(exited)),
    Effect.timeoutOrElse({
      duration: READY_WITHIN,
      orElse: () => tail.pipe(Effect.flatMap((last) => new NotReady({ address, output: last }))),
    }),
  );

  // Step 7: when the data is new, the seed adds the workspace and its people before the address is
  // printed. A failed seed leaves no record, so the next start wipes what it made and begins again.
  const seeded = yield* Option.match(alreadySeeded, {
    onSome: Effect.succeed,
    onNone: () =>
      seed({ origin: address, mailbox: mailboxOf(printed) }).pipe(
        Effect.tap((made) => recordSeeded(dataDir, made)),
        Effect.raceFirst(Deferred.await(exited)),
      ),
  });

  yield* Ref.set(printing, true);
  yield* Effect.forEach(
    addressBlock({
      address,
      workerAddress: worker.address,
      dataDir: shownPath(path, dataDir),
      providers: auth.providers,
      seeded,
    }),
    say,
    { discard: true },
  );

  return {
    address,
    workerAddress: worker.address,
    seeded,
    /** Everything printed so far, the children's lines and the address block. */
    lines: Ref.get(output),
    /** Never succeeds: fails with `ChildExited` when the Worker or the viewer stops. */
    exited: Deferred.await(exited),
  };
});

class NotInCheckout extends Schema.TaggedError<NotInCheckout, { readonly brand: unique symbol }>()(
  "NotInCheckout",
  { cwd: Schema.String },
) {
  // The command prints this message itself, so the runtime does not print it again.
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `${this.cwd} is not inside a git checkout`;
  }
}

/**
 * The root of the checkout this command runs in: a worktree's own root, not the main checkout's.
 * `git` prints nothing and fails outside a checkout, and the spawner does not look at its exit
 * status, so an empty or relative answer is the failure.
 */
const rootOfCheckout = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const printed = yield* spawner
    .string(ChildProcess.make("git", ["rev-parse", "--show-toplevel"]))
    .pipe(
      Effect.map(String.trim),
      Effect.orElseSucceed(() => ""),
    );
  return path.isAbsolute(printed) ? printed : yield* new NotInCheckout({ cwd: process.cwd() });
});

const command = Command.make(
  "dev-hosted",
  {
    reset: Flag.Boolean("reset").pipe(
      Flag.withDescription("Start from an empty data directory"),
      Flag.withDefault(false),
    ),
  },
  ({ reset }) =>
    Effect.gen(function* () {
      const root = yield* rootOfCheckout;
      const { dataDir, ports } = yield* localPlanOf(root, portIsFree);
      const stack = yield* startedStack({ dataDir, root, ports, reset, onLine: Console.log });
      // Everything runs until a signal interrupts this fiber, or a child stops.
      return yield* stack.exited;
    }).pipe(
      Effect.scoped,
      Effect.tapErrorTag(
        ["AlreadyRunning", "ChildExited", "NotReady", "NotInCheckout", "SeedFailed"],
        (error) => Console.error(error.message),
      ),
    ),
).pipe(Command.withDescription("Start the hosted Worker and the viewer on this machine"));

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  NodeRuntime.runMain,
);
