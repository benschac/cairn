import { Context, Effect, Layer, Path, Schema, Stream, String } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** Git could not say where the repository's main checkout is, or the repository has none (a bare one). */
export class NotARepository extends Schema.TaggedError<
  NotARepository,
  { readonly brand: unique symbol }
>()("NotARepository", {
  reason: Schema.String,
}) {
  operationError() {
    return { code: "not-a-repository", hint: "Run the command in a git checkout.", field: null };
  }
  override get message() {
    return `prddd needs a git repository with a main checkout: ${this.reason}`;
  }
}

/**
 * Git's common directory as seen from `directory`, as an absolute path: the main checkout's `.git`,
 * also from a linked worktree. A git that exits non-zero fails with its own stderr as the reason.
 */
export const gitCommonDir = Effect.fn("gitCommonDir")(function* (directory: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { stdout, stderr, exitCode } = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
          cwd: directory,
          env: { LC_ALL: "C" },
          extendEnv: true,
          forceKillAfter: "250 millis",
        }),
      );
      return yield* Effect.all(
        {
          stdout: Stream.mkString(Stream.decodeText(handle.stdout)),
          stderr: Stream.mkString(Stream.decodeText(handle.stderr)),
          exitCode: handle.exitCode,
        },
        { concurrency: "unbounded" },
      );
    }),
  ).pipe(Effect.mapError((error) => new NotARepository({ reason: error.message })));
  if (exitCode === 0) return String.trim(stdout);
  const reason = String.trim(stderr);
  return yield* new NotARepository({
    reason: String.isNonEmpty(reason) ? reason : `git rev-parse exited with status ${exitCode}`,
  });
});

/** The main checkout of the repository, found from git's common directory, so a linked worktree reaches the same `.cairn/` as everyone else. */
export class MainCheckout extends Context.Service<
  MainCheckout,
  { readonly root: Effect.Effect<string, NotARepository> }
>()("@prddd/cli/MainCheckout") {
  /** A main checkout at a fixed directory, for tests. */
  static readonly fixed = (root: string) =>
    Layer.succeed(MainCheckout, MainCheckout.of({ root: Effect.succeed(root) }));

  /** Asks `git rev-parse --git-common-dir` from `directory`, which defaults to the working directory. */
  static readonly layer = (directory = ".") =>
    Layer.effect(
      MainCheckout,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const path = yield* Path.Path;
        const root = gitCommonDir(directory).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.flatMap((commonDir) =>
            path.basename(commonDir) === ".git"
              ? Effect.succeed(path.dirname(commonDir))
              : Effect.fail(new NotARepository({ reason: `${commonDir} is not a .git directory` })),
          ),
        );
        return MainCheckout.of({ root });
      }),
    );
}
