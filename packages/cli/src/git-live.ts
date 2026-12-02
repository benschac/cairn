import { Manifest, SessionId, Sha, SpecSectionId, TaskId } from "@prddd/contract";
import { Array, Effect, HashSet, Layer, Option, Order, Schema, Stream, String } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Git, GitError, assemble, patchOf, rangesOf, recordedOf } from "./git.ts";
import type { Changed, Logged } from "./git.ts";
import type { FilePatch } from "@prddd/core/schedule";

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

/** The first value that is a valid id, or `null`: a malformed trailer reads as a missing one. */
const firstOf =
  <A>(is: (value: unknown) => value is A) =>
  (values: ReadonlyArray<string>): A | null =>
    Option.getOrNull(Array.findFirst(values, is));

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
    Effect.map(([sha, parents, subject, tasks, sections, sessions, files]): Logged => ({
      files: pathsOf(files),
      parents: Array.map(Array.filter(String.split(parents, " "), String.isNonEmpty), (parent) =>
        Sha.make(parent),
      ),
      sections: Array.filter(linesOf(sections), Schema.is(SpecSectionId)),
      session: firstOf(Schema.is(SessionId))(linesOf(sessions)),
      sha,
      subject,
      taskId: firstOf(Schema.is(TaskId))(linesOf(tasks)),
    })),
  );

/** One commit of `Git.history`: the sha, a separator, then the changed files as `pathsOf` reads them. */
const HISTORY_FORMAT = "--format=%x1e%H%x1f";

const HistoryRecord = Schema.Tuple([Sha, Schema.String]);

/** How `git worktree list --porcelain` starts the line with a worktree's path. */
const WORKTREE = "worktree ";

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

      const log = Effect.fn("Git.log")(function* (manifest: Manifest) {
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
        const recorded = recordedOf(manifest);
        // The commits the manifest records that the base reaches and no trailer found: work from
        // before the trailers. A sha git no longer has is not on the base, so it is never asked for.
        const trailered = HashSet.fromIterable(Array.map(fromBase, ({ sha }) => sha));
        const untrailered = Array.filter(
          Array.fromIterable(recorded),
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
          recorded,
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

      /** The worktree that has `branch` checked out, from `git worktree list --porcelain`. */
      const worktreeOf = (branch: string) =>
        Effect.map(run(["worktree", "list", "--porcelain"]), (stdout) =>
          Array.findFirst(String.split(stdout, /\n\n+/u), (block) =>
            Array.contains(String.split(block, "\n"), `branch refs/heads/${branch}`),
          ).pipe(
            Option.flatMap((block) =>
              Array.findFirst(String.split(block, "\n"), String.startsWith(WORKTREE)),
            ),
            Option.map(String.slice(String.length(WORKTREE))),
          ),
        );

      /**
       * The arguments that diff `branch` from its merge base with `base`: in the worktree that has
       * it checked out, the working tree with its uncommitted changes; otherwise the branch's head.
       */
      const diffing = Effect.fnUntraced(function* (branch: string, base: string) {
        const [mergeBase, worktree] = yield* Effect.all(
          [Effect.map(run(["merge-base", base, branch]), String.trim), worktreeOf(branch)],
          { concurrency: "unbounded" },
        );
        return Option.match(worktree, {
          onNone: () => ({ prefix: [], range: [mergeBase, branch], worktree }),
          onSome: (path) => ({ prefix: ["-C", path], range: [mergeBase], worktree }),
        });
      });

      /** The new files of the worktree, if any, that git does not track yet. */
      const untrackedOf = (prefix: ReadonlyArray<string>, worktree: Option.Option<string>) =>
        Option.match(worktree, {
          onNone: () => Effect.succeed(Array.empty<string>()),
          onSome: () =>
            Effect.map(
              run(Array.appendAll(prefix, ["ls-files", "--others", "--exclude-standard", "-z"])),
              (stdout) => Array.filter(String.split(stdout, "\x00"), String.isNonEmpty),
            ),
        });

      const changedFiles = Effect.fn("Git.changedFiles")(function* (branch: string, base: string) {
        const { prefix, range, worktree } = yield* diffing(branch, base);
        const [diffed, untracked] = yield* Effect.all(
          [
            run(
              Array.flatten([prefix, ["diff", "--name-only", "-z", "--no-renames"], range, ["--"]]),
            ),
            untrackedOf(prefix, worktree),
          ],
          { concurrency: "unbounded" },
        );
        return Array.sort(
          Array.dedupe(
            Array.appendAll(
              Array.filter(String.split(diffed, "\x00"), String.isNonEmpty),
              untracked,
            ),
          ),
          Order.String,
        );
      });

      // A new file the worktree has not added yet is a patch that adds it, as a committed one is.
      const patch = Effect.fn("Git.patch")(function* (branch: string, base: string) {
        const { prefix, range, worktree } = yield* diffing(branch, base);
        const untracked = yield* untrackedOf(prefix, worktree);
        const stdout = yield* run(
          Array.flatten([
            prefix,
            [
              "-c",
              "core.quotePath=false",
              "diff",
              "-U0",
              "--no-color",
              "--no-ext-diff",
              "--no-renames",
              "--src-prefix=a/",
              "--dst-prefix=b/",
            ],
            range,
            ["--"],
          ]),
        );
        return Array.appendAll(
          patchOf(stdout),
          Array.map(untracked, (file): FilePatch => ({
            added: 0,
            file,
            hunks: [{ count: 0, start: 0 }],
            removed: 0,
          })),
        );
      });

      return Git.of({ changedFiles, fileAt, history, log, patch, revisionsOf, userName });
    }),
  );
