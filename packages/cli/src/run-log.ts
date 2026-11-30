import { Reasoning } from "@prddd/contract";
import {
  Array,
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Random,
  Ref,
  Schema,
  Semaphore,
  String,
} from "effect";

import { checkedEntry } from "./operations/paths.ts";

/**
 * What a `prd plan` run records about itself (`spec.planning.telemetry.run-folder`): a `RunEntry`
 * for each start, step, model call, wait for the person and end, and each call's prompt and reply.
 * Every number is optional: an unknown is left out of the line, never written as 0.
 */

const Seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const StartedAt = Schema.DateTimeUtcFromString;

/** The steps of a run, in the order `prd plan` takes them; `index` and `judge` run inside the others. */
export const StepName = Schema.Literals(["map", "statements", "spec", "index", "tasks", "judge"]);
export type StepName = typeof StepName.Type;

/** Why `Planner.index` read a section: it has no entry in `spec.json`, its body changed, or prddd wrote it. */
export const IndexReason = Schema.Literals(["new", "edited", "written"]);
export type IndexReason = typeof IndexReason.Type;

/** How a model call ended: it answered, it did not, or its reply did not decode and was sent back. */
export const CallOutcome = Schema.Literals(["ok", "failed", "refused"]);
export type CallOutcome = typeof CallOutcome.Type;

export const StartEntry = Schema.Struct({
  kind: Schema.Literal("start"),
  run: Schema.String,
  at: StartedAt,
  argv: Schema.Array(Schema.String),
  part: Schema.Array(Schema.String),
  dryRun: Schema.Boolean,
  source: Schema.Literals(["cli", "api"]),
  cli: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  small: Schema.optional(Schema.String),
  /** The effort of each call that has one, by call name. */
  effort: Schema.optional(Schema.Record(Schema.String, Reasoning)),
});

export const StepEntry = Schema.Struct({
  kind: Schema.Literal("step"),
  step: StepName,
  startedAt: StartedAt,
  seconds: Seconds,
});

export const CallEntry = Schema.Struct({
  kind: Schema.Literal("call"),
  seq: Count,
  call: Schema.String,
  target: Schema.optional(Schema.String),
  reason: Schema.optional(IndexReason),
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Reasoning),
  startedAt: StartedAt,
  seconds: Seconds,
  apiSeconds: Schema.optional(Seconds),
  firstTokenSeconds: Schema.optional(Seconds),
  requestSeconds: Schema.optional(Seconds),
  uncached: Schema.optional(Count),
  cacheRead: Schema.optional(Count),
  cacheWrite: Schema.optional(Count),
  output: Schema.optional(Count),
  reasoning: Schema.optional(Count),
  costUsd: Schema.optional(Seconds),
  speed: Schema.optional(Schema.String),
  outcome: CallOutcome,
  promptChars: Schema.optional(Count),
  replyChars: Schema.optional(Count),
});

export type CallEntry = typeof CallEntry.Type;

export const WaitEntry = Schema.Struct({
  kind: Schema.Literal("wait"),
  question: Schema.String,
  startedAt: StartedAt,
  seconds: Seconds,
});

export const EndEntry = Schema.Struct({
  kind: Schema.Literal("end"),
  at: StartedAt,
  seconds: Seconds,
  outcome: Schema.Literals(["ok", "failed", "interrupted"]),
  error: Schema.optional(Schema.String),
});

/** One line of `run.jsonl`. */
export const RunEntry = Schema.Union([StartEntry, StepEntry, CallEntry, WaitEntry, EndEntry]);
export type RunEntry = typeof RunEntry.Type;

/** A `RunEntry` as the JSON line `run.jsonl` holds. */
export const RunEntryJson = Schema.fromJsonString(RunEntry);

/** Which try of a call this is: 1, and 2 for the turn that follows a refused reply. */
export const Attempt = Context.Reference<number>("@prddd/cli/RunLog/Attempt", {
  defaultValue: () => 1,
});

/** The run's record: the entries so far, and the prompt and reply of each model call. */
export interface RunLogShape {
  /** Appends `entry`. A record that cannot be written is a warning, never a failure of the run. */
  readonly record: (entry: RunEntry) => Effect.Effect<void>;
  /** Keeps the prompt and reply of call `seq`, which was a `call`. */
  readonly saved: (seq: number, call: string, prompt: string, reply: string) => Effect.Effect<void>;
  /** What the run has recorded so far. */
  readonly entries: Effect.Effect<ReadonlyArray<RunEntry>>;
  /** The run's name, `YYYYMMDD-HHmmss-xxxx`; empty for a log kept in memory. */
  readonly run: string;
  /** The folder the run writes to; empty for a log kept in memory. */
  readonly directory: string;
  /** The sequence number of the next model call, from 1. */
  readonly next: Effect.Effect<number>;
}

const HEX = String.split("0123456789abcdef", "");

/** The hex digit for 0 to 15. */
const hexOf = (value: number) => Option.getOrElse(Array.get(HEX, value), () => "0");

const pad = (width: number) => (value: number) => String.padStart(width, "0")(`${value}`);

/** `YYYYMMDD-HHmmss` in UTC. */
const stampOf = (at: DateTime.DateTime) => {
  const parts = DateTime.toPartsUtc(at);
  return `${parts.year}${pad(2)(parts.month)}${pad(2)(parts.day)}-${pad(2)(parts.hour)}${pad(2)(parts.minute)}${pad(2)(parts.second)}`;
};

/** A log that keeps its entries in a `Ref` and writes nothing. */
const memoryLog = Effect.gen(function* () {
  const entries = yield* Ref.make(Array.empty<RunEntry>());
  const counter = yield* Ref.make(0);
  return {
    directory: "",
    entries: Ref.get(entries),
    next: Ref.updateAndGet(counter, (count) => count + 1),
    record: (entry: RunEntry) => Ref.update(entries, Array.append(entry)),
    run: "",
    saved: () => Effect.void,
  } satisfies RunLogShape;
});

/** A record that could not be written is a warning, so a full disk never fails a plan. */
const warned = (what: string) => (error: { readonly message: string }) =>
  Effect.logWarning(`Could not write ${what} of the run log: ${error.message}`);

/**
 * The run's log. A command that provides no layer records nothing: every operation here goes
 * through `serviceOption`, so the other commands and the tests that never ask need no change.
 */
export class RunLog extends Context.Service<RunLog, RunLogShape>()("@prddd/cli/RunLog") {
  /** Records `entry` in the run's log, when there is one. */
  static readonly record = (entry: RunEntry) =>
    Effect.flatMap(
      Effect.serviceOption(RunLog),
      Option.match({ onNone: () => Effect.void, onSome: (log) => log.record(entry) }),
    );

  /** Keeps the prompt and reply of call `seq`, when there is a log. */
  static readonly saved = (seq: number, call: string, prompt: string, reply: string) =>
    Effect.flatMap(
      Effect.serviceOption(RunLog),
      Option.match({
        onNone: () => Effect.void,
        onSome: (log) => log.saved(seq, call, prompt, reply),
      }),
    );

  /** The sequence number for the next model call; 0 when there is no log. */
  static readonly next = Effect.flatMap(
    Effect.serviceOption(RunLog),
    Option.match({ onNone: () => Effect.succeed(0), onSome: (log) => log.next }),
  );

  /** What the run has recorded so far; nothing when there is no log. */
  static readonly entries = Effect.flatMap(
    Effect.serviceOption(RunLog),
    Option.match({
      onNone: () => Effect.succeed(Array.empty<RunEntry>()),
      onSome: (log) => log.entries,
    }),
  );

  /** Runs `effect` as step `name`, and records a `step` entry with its wall time when it ends. */
  static readonly step =
    (name: StepName) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.flatMap(DateTime.now, (startedAt) =>
        Effect.onExit(effect, () =>
          Effect.flatMap(DateTime.now, (end) =>
            RunLog.record({
              kind: "step",
              seconds: Duration.toSeconds(DateTime.distance(startedAt, end)),
              startedAt,
              step: name,
            }),
          ),
        ),
      );

  /**
   * Runs `read`, the person's answer to `question`, and records a `wait` entry with how long it
   * took, the answer or the end of input alike. The entry names the question's first line.
   */
  static readonly waited =
    (question: string) =>
    <A, E, R>(read: Effect.Effect<A, E, R>) =>
      Effect.flatMap(DateTime.now, (startedAt) =>
        Effect.onExit(read, () =>
          Effect.flatMap(DateTime.now, (answered) =>
            RunLog.record({
              kind: "wait",
              question: Option.getOrElse(Array.head(String.split(question, "\n")), () => question),
              seconds: Duration.toSeconds(DateTime.distance(startedAt, answered)),
              startedAt,
            }),
          ),
        ),
      );

  /** Keeps the entries in memory and writes nothing. */
  static readonly memory = Layer.effect(RunLog, memoryLog);

  /**
   * Makes `.cairn/runs/<run>/` under `root` and appends each entry to `run.jsonl` there as it is
   * recorded; a call's prompt and reply go in `calls/`. It takes the file system when it is built,
   * so a dry run, which gives the steps an in-memory `.cairn/`, still writes its folder to disk.
   * A project with no `.cairn/` yet is not given one, and a folder that cannot be made is a warning:
   * either way the run is kept in memory, because telemetry never stops a plan.
   */
  static readonly folder = (root: string) =>
    Layer.effect(
      RunLog,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const runs = path.join(root, ".cairn", "runs");
        const initialized = yield* fs
          .exists(path.join(root, ".cairn"))
          .pipe(Effect.orElseSucceed(() => false));
        if (!initialized) {
          return yield* memoryLog;
        }
        // A repository can commit `.cairn/runs` or its `.gitignore` as a symbolic link, and the
        // run writes the PRD and spec text: a link anywhere on the way keeps the run in memory.
        const plain = yield* Effect.forEach(
          [
            [path.join(".cairn", "runs"), "Directory"],
            [path.join(".cairn", "runs", ".gitignore"), "File"],
          ] as const,
          ([relative, kind]) => checkedEntry(root, relative, kind),
          { discard: true },
        ).pipe(
          Effect.as(true),
          Effect.catchDefect(() => Effect.succeed(false)),
        );
        if (!plain) {
          yield* Effect.logWarning(
            "The run folder is not saved: .cairn/runs or its .gitignore is not a plain entry.",
          );
          return yield* memoryLog;
        }
        const started = yield* DateTime.now;
        // The run's directory is made without `recursive`, so one that exists is a collision and
        // the four hex digits are drawn again.
        const claim = Effect.gen(function* () {
          const digits = yield* Effect.forEach(Array.range(1, 4), () =>
            Random.nextIntBetween(0, 15),
          );
          const run = `${stampOf(started)}-${Array.join(Array.map(digits, hexOf), "")}`;
          yield* fs.makeDirectory(path.join(runs, run));
          return run;
        });
        yield* fs.makeDirectory(runs, { recursive: true });
        // The folder holds the PRD and spec text and stays on the machine, even in a project whose
        // own .gitignore knows nothing of it.
        yield* fs.writeFileString(path.join(runs, ".gitignore"), "*\n");
        const run = yield* Effect.retry(claim, { times: 5 });
        const directory = path.join(runs, run);
        yield* fs.makeDirectory(path.join(directory, "calls"));
        const memory = yield* memoryLog;
        const lock = yield* Semaphore.make(1);
        return RunLog.of({
          directory,
          entries: memory.entries,
          next: memory.next,
          record: (entry) =>
            memory.record(entry).pipe(
              Effect.andThen(Schema.encodeEffect(RunEntryJson)(entry)),
              Effect.flatMap((line) =>
                lock.withPermits(1)(
                  fs.writeFileString(path.join(directory, "run.jsonl"), `${line}\n`, { flag: "a" }),
                ),
              ),
              Effect.catch(warned("an entry")),
            ),
          run,
          saved: (seq, call, prompt, reply) =>
            Effect.all(
              [
                fs.writeFileString(
                  path.join(directory, "calls", `${seq}-${call}.prompt.txt`),
                  prompt,
                ),
                fs.writeFileString(
                  path.join(directory, "calls", `${seq}-${call}.reply.txt`),
                  reply,
                ),
              ],
              { discard: true },
            ).pipe(Effect.catch(warned("a call"))),
        });
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `Could not make the run folder, so the run is not saved: ${error.message}`,
          ).pipe(Effect.andThen(memoryLog), Effect.map(RunLog.of)),
        ),
      ),
    );
}
