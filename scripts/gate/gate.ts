// Run the full local check and record its clean HEAD for the optional --skip-ci landing path.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  Array,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Logger,
  Path,
  Runtime,
  Schema,
  Stream,
  String,
} from "effect";
import { Argument, Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { replaceFile } from "../../packages/cli/src/atomic-write.ts";
import { appendRecord, RECORD_FILE, recordedCommits } from "./checked.ts";
import { holdCheckLock, LOCK_FILE } from "./lock.ts";

// Each expected failure logs its own message once (see the commands below), so the runtime is told not to print it again.
class CheckFailed extends Schema.TaggedError<CheckFailed>()("CheckFailed", {
  exitCode: Schema.Int,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `The check failed (exit ${this.exitCode}); nothing was recorded`;
  }
}

class TipUnchecked extends Schema.TaggedError<TipUnchecked>()("TipUnchecked", {
  tip: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `No local check covers ${this.tip}. Wait for CI or run pnpm check at the stack tip before landing with --skip-ci.`;
  }
}

class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  args: Schema.Array(Schema.String),
  exitCode: Schema.Int,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `git ${Array.join(this.args, " ")} exited with ${this.exitCode}`;
  }
}

// Runs git in the current directory and returns its trimmed stdout; a non-zero exit fails.
const git = Effect.fnUntraced(function* (args: Array<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [stdout, exitCode] = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make("git", args, { stderr: "inherit" }));
      return yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
        { concurrency: "unbounded" },
      );
    }),
  );
  if (exitCode !== 0) return yield* new GitFailed({ args, exitCode });
  return String.trim(stdout);
});

// A file in git's common directory, which every worktree of the repository shares.
const commonPath = (name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const common = yield* git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    return path.join(common, name);
  });

const recordPath = commonPath(RECORD_FILE);

const readRecord = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* recordPath;
  const present = yield* fs.exists(file);
  return { file, record: present ? yield* fs.readFileString(file) : "" };
});

// HEAD and whether the tree has no uncommitted or untracked changes.
const snapshot = Effect.all({
  head: git(["rev-parse", "HEAD"]),
  clean: Effect.map(git(["status", "--porcelain"]), String.isEmpty),
});

const check = Command.make("check", {}, () =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    // Held until the check ends, however it ends; HEAD and the tree are read once it is this check's turn.
    const lock = yield* commonPath(LOCK_FILE);
    const now = yield* DateTime.now;
    const worktree = yield* git(["rev-parse", "--show-toplevel"]);
    yield* holdCheckLock(lock, { pid: process.pid, since: DateTime.formatIso(now), worktree });
    const before = yield* snapshot;
    const exitCode = yield* spawner.exitCode(
      ChildProcess.make(process.execPath, ["--run", "check:tasks"], {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }),
    );
    if (exitCode !== 0) return yield* new CheckFailed({ exitCode });
    const after = yield* snapshot;
    const short = String.takeLeft(after.head, 7);
    if (!(before.clean && after.clean && before.head === after.head)) {
      return yield* Effect.logWarning(
        `Passed, but ${short} was not recorded as checked: the tree had uncommitted changes or HEAD moved.`,
      );
    }
    const { file, record } = yield* readRecord;
    yield* replaceFile(file, appendRecord(record, after.head));
    return yield* Effect.logInfo(`Recorded ${short} as checked.`);
  }).pipe(
    Effect.scoped,
    // Each expected failure logs its own message once; the runtime prints anything else.
    Effect.tapErrorTag(["CheckFailed", "GitFailed"], (error) => Effect.logError(error.message)),
  ),
).pipe(Command.withDescription("Run pnpm check and record HEAD as checked when it passes"));

const verifyChecked = Command.make("verify-checked", { tip: Argument.String("tip") }, ({ tip }) =>
  Effect.gen(function* () {
    // Resolve the tip first. --ignore-missing below is only for old receipts whose commits were pruned.
    const commit = yield* git(["rev-parse", "--verify", "--end-of-options", `${tip}^{commit}`]);
    const checked = recordedCommits((yield* readRecord).record);
    const uncovered = yield* git(
      Array.appendAll(["rev-list", "--ignore-missing", "-n", "1", commit, "--not"], checked),
    );
    if (String.isNonEmpty(uncovered)) return yield* new TipUnchecked({ tip: commit });
    return yield* Effect.logInfo(`Local check covers ${commit}.`);
  }).pipe(
    Effect.tapErrorTag(["TipUnchecked", "GitFailed"], (error) => Effect.logError(error.message)),
  ),
).pipe(Command.withDescription("Verify that a recorded local check covers the stack tip"));

const logger = Logger.layer([Logger.withConsoleError(Logger.formatSimple)]);

Command.make("gate").pipe(
  Command.withSubcommands([check, verifyChecked]),
  Command.run({ version: "0.0.0" }),
  Effect.provide(Layer.mergeAll(logger, NodeServices.layer)),
  NodeRuntime.runMain,
);
