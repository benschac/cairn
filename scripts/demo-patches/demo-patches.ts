// Write the patches the demo's viewer would fetch from `prd serve` as static files, so the deployed demo shows code
// without a server (see spec.viewer.demo-data).
//
//   node scripts/demo-patches/demo-patches.ts
//
// For each commit in apps/viewer/src/demo-trace.json it writes `git show --patch <sha>` to
// apps/viewer/public/api/commits/<sha>: the arguments `spec.patch-routes` gives the server. A task's whole diff is its
// commits' patches, so it needs nothing more. A commit git does not have, as in a shallow clone, is skipped and named;
// the script still succeeds.

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Trace } from "@prddd/contract";
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Layer,
  Logger,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { replaceFile } from "../../packages/cli/src/atomic-write.ts";

const TRACE = "apps/viewer/src/demo-trace.json";
const OUTPUT = "apps/viewer/public/api";

/** What the demo build ships: every commit's patch, which is also all a task's whole diff reads. */
export interface Wanted {
  readonly commits: ReadonlyArray<string>;
}

/** The patches a trace needs: one for each commit a task holds. */
export const wantedOf = (trace: Trace): Wanted => ({
  commits: Array.dedupe(
    Array.flatMap(trace.tasks, (task) => Array.map(task.commits, (commit) => commit.sha)),
  ),
});

/** What a run wrote and what it left out because git does not have the commit. */
export interface Written {
  readonly skipped: ReadonlyArray<string>;
  readonly written: ReadonlyArray<string>;
}

/**
 * Runs each wanted patch in `repo` and writes it under `output`, a path of the same shape as the route: `commits/<sha>`.
 * A git failure skips that patch.
 */
export const writePatches = Effect.fn("demo-patches.writePatches")(function* (
  repo: string,
  output: string,
  wanted: Wanted,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Git's stdout, or none when it exits non-zero.
  const git = (args: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make("git", args, { cwd: repo }));
        const [stdout, exitCode] = yield* Effect.all(
          [
            Stream.mkString(Stream.decodeText(handle.stdout)),
            // Drained so a full pipe cannot stall git.
            Stream.runDrain(handle.stderr).pipe(Effect.andThen(handle.exitCode)),
          ],
          { concurrency: "unbounded" },
        );
        return exitCode === 0 ? Option.some(stdout) : Option.none<string>();
      }),
    );
  const one = Effect.fnUntraced(function* (
    name: string,
    args: ReadonlyArray<string>,
    segments: ReadonlyArray<string>,
  ) {
    const maybeText = yield* git(args);
    return yield* Option.match(maybeText, {
      onNone: () => Effect.succeed(Option.none<string>()),
      onSome: (text) => {
        const file = path.join(output, ...segments);
        return fs
          .makeDirectory(path.dirname(file), { recursive: true })
          .pipe(Effect.andThen(replaceFile(file, text)), Effect.as(Option.some(name)));
      },
    });
  });
  const outcomes = yield* Effect.forEach(
    wanted.commits,
    (sha) => {
      const name = `commits/${sha}`;
      return one(name, ["show", "--patch", sha], ["commits", sha]).pipe(
        Effect.map((maybeWritten) => ({ maybeWritten, name })),
      );
    },
    { concurrency: 8 },
  );
  return {
    skipped: Array.map(
      Array.filter(outcomes, ({ maybeWritten }) => Option.isNone(maybeWritten)),
      ({ name }) => name,
    ),
    written: Array.map(
      Array.filter(outcomes, ({ maybeWritten }) => Option.isSome(maybeWritten)),
      ({ name }) => name,
    ),
  } satisfies Written;
});

const demoPatches = Effect.fn("demo-patches")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = yield* path.fromFileUrl(new URL("../../", import.meta.url));
  const trace = yield* fs
    .readFileString(path.join(repo, TRACE))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Trace))));
  // What an earlier run wrote is not this trace's: a dropped commit's patch must not ship.
  yield* fs.remove(path.join(repo, OUTPUT), { force: true, recursive: true });
  const { skipped, written } = yield* writePatches(repo, path.join(repo, OUTPUT), wantedOf(trace));
  yield* Console.log(`wrote ${Array.length(written)} patches under ${OUTPUT}`);
  yield* Effect.forEach(skipped, (name) => Console.log(`skipped ${name}: git does not have it`));
});

if (import.meta.main) {
  const logger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);
  demoPatches().pipe(
    Effect.provide(Layer.mergeAll(logger, NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
