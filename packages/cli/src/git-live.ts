import { Manifest, SessionId, Sha, SpecSectionId, TaskId } from "@prddd/contract";
import type { Backfill } from "@prddd/contract";
import {
  Array,
  Effect,
  HashSet,
  Layer,
  Option,
  Predicate,
  Schema,
  Stream,
  String,
  Struct,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Git, GitError, assemble, backfilledOf, rangesOf } from "./git.ts";
import type { Changed, Logged } from "./git.ts";

/** Starts each commit's record, so a subject or a file name cannot split one. */
const RECORD = "\x1e";
const FIELD = "\x1f";

/**
 * The sha, the parents, the subject and the three prddd trailers, each trailer's values one per
 * line, then a separator. `--name-only` prints the changed files after it, and `-z` prints each
 * one as it is, ended by a NUL, where git would otherwise quote and escape a name with a space or
 * a character outside ASCII.
 */
const LOG_FORMAT = `--format=%x1e${Array.join(
  [
    "%H",
    "%P",
    "%s",
    "%(trailers:key=Cairn-Task,valueonly)",
    "%(trailers:key=Cairn-Section,valueonly)",
    "%(trailers:key=Cairn-Session,valueonly)",
    "",
  ],
  "%x1f",
)}`;

/** The paths in a record's file block: a NUL and a newline, then each path ended by a NUL. */
const pathsOf = (block: string): ReadonlyArray<string> =>
  Array.filter(String.split(String.replace("\x00\n", "")(block), "\x00"), String.isNonEmpty);

const linesOf = (text: string): ReadonlyArray<string> =>
  Array.filter(Array.map(String.split(text, "\n"), String.trim), String.isNonEmpty);

/**
 * The first value that is a valid id, or `null`. A malformed task or section trailer reads as a
 * missing one; a malformed session is kept apart by `malformedOf`, since a missing one is allowed.
 */
const firstOf =
  <A>(is: (value: unknown) => value is A) =>
  (values: ReadonlyArray<string>): A | null =>
    Option.getOrNull(Array.findFirst(values, is));

/** The first `Cairn-Session` value that is not a session id. */
const malformedOf = (values: ReadonlyArray<string>): Option.Option<string> =>
  Array.findFirst(values, Predicate.not(Schema.is(SessionId)));

const LogRecord = Schema.Tuple([
  Sha,
  Schema.String,
  Schema.String,
  Schema.String,
  Schema.String,
  Schema.String,
  Schema.String,
]);

const decodeRecord = (record: string) =>
  Schema.decodeUnknownEffect(LogRecord)(String.split(record, FIELD)).pipe(
    Effect.map(([sha, parents, subject, tasks, sections, sessions, files]): Logged => {
      const logged: Logged = {
        files: pathsOf(files),
        parents: Array.map(Array.filter(String.split(parents, " "), String.isNonEmpty), (parent) =>
          Sha.make(parent),
        ),
        sections: Array.filter(linesOf(sections), Schema.is(SpecSectionId)),
        session: firstOf(Schema.is(SessionId))(linesOf(sessions)),
        sha,
        subject,
        taskId: firstOf(Schema.is(TaskId))(linesOf(tasks)),
      };
      return Option.match(malformedOf(linesOf(sessions)), {
        onNone: () => logged,
        onSome: (malformedSession): Logged => Struct.assign(logged, { malformedSession }),
      });
    }),
  );

/** One commit of `Git.history`: the sha, a separator, then the changed files as `pathsOf` reads them. */
const HISTORY_FORMAT = "--format=%x1e%H%x1f";

const HistoryRecord = Schema.Tuple([Sha, Schema.String]);

/** `Git` read by running git in `directory`, which defaults to the working directory. */
export const layer = (directory = ".") =>
  Layer.effect(
    Git,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const run = (args: ReadonlyArray<string>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(ChildProcess.make("git", args, { cwd: directory }));
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [
                Stream.mkString(Stream.decodeText(handle.stdout)),
                Stream.mkString(Stream.decodeText(handle.stderr)),
                handle.exitCode,
              ],
              { concurrency: "unbounded" },
            );
            return exitCode === 0
              ? stdout
              : yield* new GitError({ args, detail: String.trim(stderr), exitCode });
          }),
        ).pipe(
          Effect.catchTag("PlatformError", (error) =>
            Effect.fail(new GitError({ args, detail: error.message, exitCode: null })),
          ),
        );

      const read = (revisions: ReadonlyArray<string>) => {
        const args = Array.flatten([
          ["log", "-z", "--no-renames", "--name-only", LOG_FORMAT],
          revisions,
          ["--"],
        ]);
        return run(args).pipe(
          Effect.flatMap((stdout) =>
            Effect.forEach(Array.drop(String.split(stdout, RECORD), 1), (record) =>
              decodeRecord(record).pipe(
                Effect.mapError(
                  (error) => new GitError({ args, detail: error.message, exitCode: null }),
                ),
              ),
            ),
          ),
        );
      };

      const log = Effect.fn("Git.log")(function* (manifest: Manifest, backfill: Backfill) {
        const base = manifest.baseBranch;
        const [heads, reachable, fromBase] = yield* Effect.all(
          [
            run(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"]),
            run(["rev-list", base, "--"]),
            read(["-E", "--grep=^Cairn-Task:", base]),
          ],
          { concurrency: "unbounded" },
        );
        const branches = HashSet.fromIterable(linesOf(heads));
        const ranges = rangesOf(manifest, (branch) => HashSet.has(branches, branch));
        const shasOf = (stdout: string) => Array.map(linesOf(stdout), (sha) => Sha.make(sha));
        const onBase = HashSet.fromIterable(shasOf(reachable));
        const backfilled = backfilledOf(backfill);
        // The commits the backfill names that the base reaches and no trailer found: work from
        // before the trailers. A sha git no longer has is not on the base, so it is never asked for.
        const trailered = HashSet.fromIterable(Array.map(fromBase, ({ sha }) => sha));
        const untrailered = Array.filter(
          Array.fromIterable(backfilled),
          (sha) => HashSet.has(onBase, sha) && !HashSet.has(trailered, sha),
        );
        const [fromBranches, walked, fromRecords] = yield* Effect.all(
          [
            Effect.forEach(
              ranges,
              ({ branch, from }) =>
                Effect.map(read([`${from}..${branch}`]), (commits) => ({ branch, commits })),
              { concurrency: 4 },
            ),
            // One walk over the base and every task branch: no parent before all of its children,
            // and otherwise by commit time, so a task's commits on two branches interleave by date.
            run(
              Array.flatten([
                ["rev-list", "--date-order", base],
                Array.map(ranges, ({ branch }) => branch),
                ["--"],
              ]),
            ),
            Effect.forEach(
              Array.chunksOf(untrailered, 200),
              (shas) => read(Array.prepend(shas, "--no-walk")),
              { concurrency: 4 },
            ),
          ],
          { concurrency: "unbounded" },
        );
        return assemble(
          onBase,
          fromBranches,
          Array.appendAll(fromBase, Array.flatten(fromRecords)),
          shasOf(walked),
          backfilled,
        );
      });

      const history = Effect.fn("Git.history")(function* (base: string, n: number) {
        const args = [
          "log",
          "-z",
          "--no-renames",
          "--name-only",
          `--max-count=${n}`,
          HISTORY_FORMAT,
          base,
          "--",
        ];
        const stdout = yield* run(args);
        return yield* Effect.forEach(Array.drop(String.split(stdout, RECORD), 1), (record) =>
          Schema.decodeUnknownEffect(HistoryRecord)(String.split(record, FIELD)).pipe(
            Effect.map(([sha, files]): Changed => ({ files: pathsOf(files), sha })),
            Effect.mapError(
              (error) => new GitError({ args, detail: error.message, exitCode: null }),
            ),
          ),
        );
      });

      const userName = run(["config", "user.name"]).pipe(
        Effect.map((stdout) => Option.liftPredicate(String.trim(stdout), String.isNonEmpty)),
        // git exits 1 for a key that is not set.
        Effect.catchIf(
          (error) => error.exitCode === 1,
          () => Effect.succeedNone,
        ),
      );

      // `./` reads the path from `directory`, as `revisionsOf`'s pathspec does.
      const fileAt = (path: string, revision: string) => run(["show", `${revision}:./${path}`]);

      const revisionsOf = Effect.fn("Git.revisionsOf")(function* (path: string, limit: number) {
        const args = ["log", `--max-count=${limit}`, "--format=%H", "HEAD", "--", path];
        const stdout = yield* run(args);
        return yield* Effect.forEach(linesOf(stdout), (line) =>
          Schema.decodeEffect(Sha)(line).pipe(
            Effect.mapError(
              (error) => new GitError({ args, detail: error.message, exitCode: null }),
            ),
          ),
        );
      });

      return Git.of({ fileAt, history, log, revisionsOf, userName });
    }),
  );
