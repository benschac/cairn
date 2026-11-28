// Write the patches the demo's viewer would fetch from `cairn serve` as static files, so the deployed demo shows code
// without a server (see spec.viewer.demo-data).
//
//   node scripts/demo-patches/demo-patches.ts
//
// For each commit in apps/viewer/src/demo-trace.json it writes `git show --patch <sha>` to
// apps/viewer/public/api/commits/<sha>, and for each task with commits `git diff --patch <base> <head>` to
// apps/viewer/public/api/diffs/<base>/<head>: the arguments `spec.patch-routes` gives the server. A commit git does
// not have, as in a shallow clone, is skipped and named; the script still succeeds.

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Trace } from "@cairn/contract";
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

/** The range of a task's whole diff: the first parent of its oldest commit to its newest commit. */
export interface Range {
  readonly base: string;
  readonly head: string;
}

/** What the demo build ships: every commit's patch and every task's whole-diff patch. */
export interface Wanted {
  readonly commits: ReadonlyArray<string>;
  readonly ranges: ReadonlyArray<Range>;
}

/**
 * The patches a trace needs. A range is the one `rangeOf` gives in the viewer: from the first parent
 * of the task's oldest commit to its newest commit; a task whose oldest commit has no parent has none.
 */
export const wantedOf = (trace: Trace): Wanted => ({
  commits: Array.dedupe(
    Array.flatMap(trace.tasks, (task) => Array.map(task.commits, (commit) => commit.sha)),
  ),
  ranges: Array.dedupeWith(
    Array.getSomes(
      Array.map(trace.tasks, (task) =>
        Option.all({
          base: Option.flatMap(Array.head(task.commits), (oldest) => Array.head(oldest.parents)),
          head: Option.map(Array.last(task.commits), (newest) => newest.sha),
        }),
      ),
    ),
    (a, b) => a.base === b.base && a.head === b.head,
  ),
});

/** What a run wrote and what it left out because git does not have the commit. */
export interface Written {
  readonly skipped: ReadonlyArray<string>;
  readonly written: ReadonlyArray<string>;
}

/**
 * Runs each wanted patch in `repo` and writes it under `output`, a path of the same shape as the route: `commits/<sha>`
 * and `diffs/<base>/<head>`. A git failure skips that patch.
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
  const outcomes = yield* Effect.all(
    Array.appendAll(
      Array.map(wanted.commits, (sha) => {
        const name = `commits/${sha}`;
        return one(name, ["show", "--patch", sha], ["commits", sha]).pipe(
          Effect.map((maybeWritten) => ({ maybeWritten, name })),
        );
      }),
      Array.map(wanted.ranges, ({ base, head }) => {
        const name = `diffs/${base}/${head}`;
        return one(name, ["diff", "--patch", base, head], ["diffs", base, head]).pipe(
          Effect.map((maybeWritten) => ({ maybeWritten, name })),
        );
      }),
    ),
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
