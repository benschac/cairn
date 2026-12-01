// Regenerate apps/viewer/src/demo-trace.json from the repo's .cairn files, so a plan change does not need it synced by hand.
//
//   pnpm demo-trace            write the file
//   pnpm demo-trace --check    write nothing; exit non-zero naming the first difference when the file is stale
//
// The Trace is built by `traceOf` from the PRD, the spec, the manifest, the spec index, `.cairn/backfill.json` and the
// commits of HEAD's ancestry. The manifest is the plan only. A task's commits are those HEAD reaches that carry its
// Cairn-Task trailer or that the backfill names for it, by the rule `derive` uses; a task with one has landed and the
// rest are pending. Only HEAD is read, never a branch name, `main` or `origin/*`, so one commit gives the same file on
// every machine. A commit that carries a trailer and also regenerates this file is not in its own ancestry until it is
// made, so the file is regenerated after it. The events are synthesized: a landed task gets `running` then `done` (a
// gated one passes through `blocked_on_human` and a human approval), stamped with the task's time in `events.jsonl`,
// else its last commit's time. The `running` event names the model only for a task one of whose commits names a
// session, so the viewer shows the rest as planned.

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  BackfillJson,
  Event,
  EventJson,
  Manifest,
  SpecIndexJson,
  TraceShared,
  defaultConfig,
} from "@prddd/contract";
import { GitCommit } from "@prddd/core/derive";
import { rollupOf } from "@prddd/core/rollup";
import { PRD_PATH, SPEC_PATH, traceOf } from "@prddd/core/trace";
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Formatter,
  Layer,
  Logger,
  Option,
  Path,
  Predicate,
  Record,
  Runtime,
  Schema,
  Stream,
  String,
} from "effect";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { replaceFile } from "../../packages/cli/src/atomic-write.ts";
import { eventsOf, firstDifference, latest, LOG_FORMAT, parseLogged, progressOf } from "./plan.ts";

const OUTPUT = "apps/viewer/src/demo-trace.json";
const APPROVER = "human:benjamin";

class Stale extends Schema.TaggedError<Stale>()("Stale", { difference: Schema.String }) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `${OUTPUT} is stale (${this.difference}); run pnpm demo-trace`;
  }
}

class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", {
  command: Schema.String,
  exitCode: Schema.Int,
  stderr: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `${this.command} exited with ${this.exitCode}: ${this.stderr}`;
  }
}

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest));
const decodeIndex = Schema.decodeUnknownEffect(SpecIndexJson);
const decodeBackfill = Schema.decodeUnknownEffect(BackfillJson);
// The demo is a shared export: it carries none of the private fields.
const encodeTrace = Schema.encodeEffect(TraceShared);
const decodeRecorded = Schema.decodeUnknownEffect(EventJson);
const decodeEvents = Schema.decodeUnknownEffect(Schema.Array(Event));
const decodeCommits = Schema.decodeUnknownEffect(Schema.Array(GitCommit));

const build = Effect.fn("demo-trace.build")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const repo = yield* path.fromFileUrl(new URL("../../", import.meta.url));
  const read = (file: string) => fs.readFileString(path.join(repo, file));

  const [prd, spec, manifestText, indexText, recordedText, backfillText] = yield* Effect.all(
    [
      read(PRD_PATH),
      read(SPEC_PATH),
      read(".cairn/manifest.json"),
      read(".cairn/spec.json"),
      read(".cairn/events.jsonl"),
      read(".cairn/backfill.json"),
    ],
    { concurrency: "unbounded" },
  );
  const recorded = yield* Effect.forEach(
    Array.filter(String.split(recordedText, "\n"), String.isNonEmpty),
    (line) => decodeRecorded(line),
  );
  const recordedAt = Record.fromEntries(Array.map(recorded, ({ taskId, ts }) => [taskId, ts]));
  const manifest = yield* decodeManifest(manifestText);
  const index = yield* decodeIndex(indexText);
  const backfill = yield* decodeBackfill(backfillText);

  // Runs a command in the repository, feeding it `stdin`, and returns its stdout; a non-zero exit fails with its stderr.
  const sh = (
    command: string,
    args: ReadonlyArray<string>,
    stdin: Stream.Stream<Uint8Array> | "ignore",
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd: repo, stdin }));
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
          : yield* new CommandFailed({ command, exitCode, stderr: String.trim(stderr) });
      }),
    );
  // HEAD's ancestry, newest first with no parent before its children, as `Git.log` walks it.
  const output = yield* sh(
    "git",
    ["log", "--date-order", "--no-renames", "--name-only", `--format=${LOG_FORMAT}`, "HEAD", "--"],
    "ignore",
  );
  const logged = parseLogged(output);
  const progress = progressOf(manifest.tasks, backfill, logged);
  const head = yield* Effect.fromOption(Array.head(logged)).pipe(Effect.orDie);
  const progressFor = (task: Manifest["tasks"][number]) =>
    Option.getOrElse(Record.get(progress, task.id), () => ({
      commits: [],
      status: "pending" as const,
    }));
  // The derivation takes a task's commits newest first, as `Git.log` lists them, and hands them on
  // oldest first again. Each carries the task's spec sections, as the demo always showed them.
  const commits = yield* decodeCommits(
    Array.flatMap(manifest.tasks, (task) =>
      Array.map(Array.reverse(progressFor(task).commits), ({ ts: _ts, ...commit }) => ({
        ...commit,
        branch: null,
        onBase: true,
        sections: task.specSections,
      })),
    ),
  );
  const events = Array.flatMap(manifest.tasks, (task) => {
    const { commits: own, status } = progressFor(task);
    return eventsOf(
      task,
      status,
      Array.some(own, ({ session }) => Predicate.isNotNull(session)),
      task.humanGate.required,
      APPROVER,
      Option.getOrElse(Record.get(recordedAt, task.id), () =>
        latest(
          Array.map(own, ({ ts }) => ts),
          head.ts,
        ),
      ),
    );
  });

  const trace = traceOf({
    backfill,
    commits,
    config: defaultConfig,
    events: yield* decodeEvents(events),
    judgments: [],
    // Notes are in cairn.db on the machine that wrote them, so the demo carries none.
    notes: [],
    manifest,
    prd,
    rollup: rollupOf,
    spec,
    specIndex: index.sections,
  });
  const encoded = yield* encodeTrace(trace);
  // Formatted as `pnpm check` wants it: oxfmt decides which arrays fit on one line.
  const text = yield* sh(
    path.join(repo, "node_modules/.bin/oxfmt"),
    ["--stdin-filepath", OUTPUT],
    Stream.encodeText(Stream.make(Formatter.formatJson(encoded, { space: 2 }))),
  );
  return { file: path.join(repo, OUTPUT), text };
});

const demoTrace = Effect.fn("demo-trace")(function* ({ check }: { check: boolean }) {
  const fs = yield* FileSystem.FileSystem;
  const { file, text } = yield* build();
  if (check) {
    const committed = yield* fs.readFileString(file);
    yield* Option.match(firstDifference(committed, text), {
      onNone: () => Console.log(`${OUTPUT} is up to date`),
      onSome: (difference) => Effect.fail(new Stale({ difference })),
    });
  } else {
    // Replaced whole: the Vite dev server watches this file and would decode it half written.
    yield* replaceFile(file, text);
    yield* Console.log(`wrote ${OUTPUT}`);
  }
});

const command = Command.make(
  "demo-trace",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Write nothing; fail when the file differs from what would be written"),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    demoTrace(input).pipe(
      Effect.tapErrorTag(["Stale", "CommandFailed"], (error) => Effect.logError(error.message)),
    ),
).pipe(Command.withDescription(`Regenerate ${OUTPUT} from the .cairn files`));

const logger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(Layer.mergeAll(logger, NodeServices.layer)),
  NodeRuntime.runMain,
);
