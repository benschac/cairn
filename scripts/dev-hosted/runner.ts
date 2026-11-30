// Runs one Alchemy declaration on this machine with `alchemy dev`, for `pnpm dev:hosted` and its
// tests (see spec.hosted-launch.local-development.one-declaration).
//
// What the installed Alchemy (2.0.0-beta.87) gives a caller, found by running it:
//
// - It has no flag for where local data goes. Everything it writes (state, the local database,
//   buckets, mail, bundles, logs) goes under `.alchemy` in the child's working directory, so the
//   runner starts the child in `dataDir`. A declaration therefore names its files by absolute
//   path (`import.meta.dirname`), not relative to the working directory.
// - It has no flag for the Worker's port. The declaration sets `dev.port`, so the runner passes the
//   port in `PORT_VARIABLE` and the declaration reads it.
// - `Cloudflare.state()` keeps state in a Worker on Cloudflare and needs a credential even when
//   every resource is local. A declaration that runs here uses `Alchemy.localState()` for local runs.

import {
  Array,
  Deferred,
  Effect,
  FileSystem,
  Option,
  Path,
  Queue,
  Record,
  Ref,
  Schema,
  Stream,
  String,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** The variable a declaration reads its Worker's local port from. */
export const PORT_VARIABLE = "PRDDD_DEV_PORT";

/** The Alchemy stage local runs use, so local state never shares a name with a deployed stage. */
export const LOCAL_STAGE = "local";

/** The one declaration of the hosted stack, which `alchemy deploy` runs too. */
export const HOSTED_DECLARATION = "apps/hosted/alchemy.run.ts";

const REPO = `${import.meta.dirname}/../..`;

/**
 * What `alchemy dev` prints when it could not plan the stack or could not start a resource. It
 * keeps running after either, waiting for a file to change, so the runner has to read the line.
 */
const FAILURES = ["alchemy dev: run failed", "alchemy dev: apply failed"];

/** How many of the child's last lines an error carries. */
const TAIL = 40;

export class RunnerFailed extends Schema.TaggedError<RunnerFailed>()("RunnerFailed", {
  reason: Schema.Literals(["exited", "run-failed"]),
  output: Schema.Array(Schema.String),
}) {
  override get message() {
    const what = this.reason === "exited" ? "exited before" : "failed before";
    return `alchemy dev ${what} the Worker was ready:\n${Array.join(this.output, "\n")}`;
  }
}

export interface LocalRunnerOptions {
  /** The absolute path of the `alchemy.run.ts` to run. */
  readonly declaration: string;
  /** Where the local runtime keeps its data. Made when it does not exist. */
  readonly dataDir: string;
  readonly ports: { readonly worker: number };
  /** The settings the declaration reads. Nothing else of this process's environment is passed. */
  readonly env: Record.ReadonlyRecord<string, string>;
}

const isCloudflareName = (name: string) =>
  String.startsWith("CLOUDFLARE_")(name) || String.startsWith("CF_")(name);

/**
 * The child's whole environment: `env`, the parent's `PATH` and `HOME`, the Worker's port, and
 * Alchemy's telemetry turned off. No Cloudflare variable gets through, from either side.
 */
export const childEnvOf = (
  parent: Record.ReadonlyRecord<string, string | undefined>,
  options: Pick<LocalRunnerOptions, "env" | "ports">,
): Record<string, string> =>
  Record.filter(
    {
      ...Record.getSomes({
        PATH: Option.fromNullishOr(parent["PATH"]),
        HOME: Option.fromNullishOr(parent["HOME"]),
      }),
      ...options.env,
      [PORT_VARIABLE]: `${options.ports.worker}`,
      ALCHEMY_TELEMETRY_DISABLED: "1",
    },
    (_value, name) => !isCloudflareName(name),
  );

/** The arguments of `alchemy`: they name the declaration and nothing in it. */
export const runnerArgs = (declaration: string): ReadonlyArray<string> => [
  "dev",
  "--no-input",
  "--stage",
  LOCAL_STAGE,
  declaration,
];

/**
 * Starts `alchemy dev` on `declaration` and waits until its Worker answers at the returned
 * address. Closing the scope stops the child. `lines` is every line the child has printed, from
 * the first.
 */
export const localRunner = Effect.fn("localRunner")(function* (options: LocalRunnerOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* fs.makeDirectory(options.dataDir, { recursive: true });

  const address = `http://localhost:${options.ports.worker}`;
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      path.join(REPO, "node_modules/.bin/alchemy"),
      runnerArgs(options.declaration),
      {
        cwd: options.dataDir,
        env: childEnvOf(process.env, options),
        stdin: "ignore",
        forceKillAfter: "5 seconds",
      },
    ),
  );

  const printed = yield* Queue.unbounded<string>();
  const seen = yield* Ref.make(Array.empty<string>());
  const ready = yield* Deferred.make<void, RunnerFailed>();
  const failed = (reason: RunnerFailed["reason"]) =>
    Ref.get(seen).pipe(
      Effect.flatMap((output) => Deferred.fail(ready, new RunnerFailed({ reason, output }))),
    );
  yield* handle.all.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.gen(function* () {
        yield* Queue.offer(printed, line);
        yield* Ref.update(seen, (lines) => Array.takeRight(Array.append(lines, line), TAIL));
        if (String.includes(`ready at ${address}`)(line)) yield* Deferred.succeed(ready, undefined);
        if (Array.some(FAILURES, (failure) => String.includes(failure)(line))) {
          yield* failed("run-failed");
        }
      }),
    ),
    // The output ends when the child does.
    Effect.andThen(failed("exited")),
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* Deferred.await(ready);

  return { address, lines: Stream.fromQueue(printed) };
});
