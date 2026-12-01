import { SessionId, Sha, TaskId } from "@prddd/contract";
import type { Actor, Backfill, EventStatus, ManifestTask, TaskStatus } from "@prddd/contract";
import { commitsByTaskOf } from "@prddd/core/derive";
import type { GitCommit } from "@prddd/core/derive";
import { Array, DateTime, Match, Option, pipe, Record, Schema, String } from "effect";

/**
 * A commit of `HEAD`'s ancestry as `git log` prints it for the demo: its sha, parents, subject,
 * commit time and changed files, and the task and session its trailers name.
 */
export interface Logged {
  readonly files: ReadonlyArray<string>;
  readonly parents: ReadonlyArray<Sha>;
  readonly session: SessionId | null;
  readonly sha: Sha;
  readonly subject: string;
  /** The first valid `Cairn-Task` trailer: a malformed one reads as a missing one, as `Git.log` reads it. */
  readonly taskId: TaskId | null;
  readonly ts: DateTime.Utc;
}

/**
 * The format `git log --name-only` is run with: a \x01 byte opens each commit, then the sha, the
 * parents, the subject, the commit time and the `Cairn-Task` and `Cairn-Session` values, each on
 * its own line with a comma between two values.
 */
export const LOG_FORMAT =
  "%x01%H%n%P%n%s%n%cI%n%(trailers:key=Cairn-Task,valueonly,separator=%x2C)%n%(trailers:key=Cairn-Session,valueonly,separator=%x2C)";

const nonEmpty = (lines: ReadonlyArray<string>) => Array.filter(lines, String.isNonEmpty);

/** The first of a line's comma-separated values that `is` accepts, or `null`. */
const firstOf =
  <A>(is: (value: unknown) => value is A) =>
  (line: string): A | null =>
    Option.getOrNull(Array.findFirst(Array.map(String.split(line, ","), String.trim), is));

/** Reads the output of `git log --name-only --format=LOG_FORMAT`, one entry per commit, in its order. */
export const parseLogged = (output: string): ReadonlyArray<Logged> =>
  Array.getSomes(
    Array.map(nonEmpty(String.split(output, "\x01")), (block) => {
      const lines = String.split(block, "\n");
      return Option.all({
        sha: Option.filter(Array.get(lines, 0), Schema.is(Sha)),
        parents: Option.map(Array.get(lines, 1), (line) =>
          Array.filter(String.split(line, " "), Schema.is(Sha)),
        ),
        subject: Array.get(lines, 2),
        ts: Option.flatMap(Array.get(lines, 3), (line) => DateTime.make(line)),
        taskId: Option.map(Array.get(lines, 4), firstOf(Schema.is(TaskId))),
        session: Option.map(Array.get(lines, 5), firstOf(Schema.is(SessionId))),
        files: Option.some(nonEmpty(Array.drop(lines, 6))),
      }).pipe(Option.map(({ ts, ...rest }) => ({ ...rest, ts: DateTime.toUtc(ts) })));
    }),
  );

/** One manifest task as the demo derives it from `HEAD`'s ancestry. */
export interface Progress {
  /** Its own commits, oldest first. */
  readonly commits: ReadonlyArray<Logged>;
  /** `landed` when it has a commit of its own, else `pending`. */
  readonly status: TaskStatus;
}

/**
 * Each task's own commits among `logged`, `HEAD`'s ancestry newest first, by the rule `derive`
 * uses (`commitsByTaskOf`): a commit goes to the task its `Cairn-Task` trailer names, and one with
 * none to the task `backfill` names for it. Every commit `HEAD` reaches counts as on the base, so a
 * task with a commit of its own has landed and the rest are pending. The answer depends only on the
 * commit `HEAD` names, never on which branches a machine has.
 */
export const progressOf = (
  tasks: ReadonlyArray<Pick<ManifestTask, "id">>,
  backfill: Backfill,
  logged: ReadonlyArray<Logged>,
): Record.ReadonlyRecord<TaskId, Progress> => {
  const bySha = Record.fromIterableBy(logged, ({ sha }) => sha);
  const commits = Array.map(logged, (commit): GitCommit => ({
    branch: null,
    files: commit.files,
    onBase: true,
    parents: commit.parents,
    sections: [],
    session: commit.session,
    sha: commit.sha,
    subject: commit.subject,
    taskId: commit.taskId,
  }));
  const owned = commitsByTaskOf(backfill, commits);
  return Record.fromIterableWith(tasks, ({ id }) => {
    const own = Array.reverse(
      Array.getSomes(
        Array.map(
          Option.getOrElse(Record.get(owned, id), (): ReadonlyArray<GitCommit> => []),
          ({ sha }) => Record.get(bySha, sha),
        ),
      ),
    );
    return [
      id,
      { commits: own, status: Array.isReadonlyArrayNonEmpty(own) ? "landed" : "pending" },
    ] as const;
  });
};

/** One event the demo records for a task. */
export interface DemoEvent {
  readonly actor: Actor;
  readonly model?: string;
  readonly reasoning?: string;
  readonly status: Exclude<EventStatus, "pending">;
  readonly taskId: string;
  readonly ts: string;
}

/**
 * The events that reach the task's recorded status: `running`, then `blocked_on_human` and a human's
 * `done` when the task is gated, else the orchestrator's `done`. A running task has `running` alone, a
 * failed one `running` then `failed`, a blocked one `running` then `blocked_on_human`, and a pending one none. The `running` event names the model and reasoning only when `ran` says a commit of the task names a session, the one
 * sign that an agent ran it; any other task shows as planned. A landed task gets the events of a finished one: no
 * event can say `landed`, so the derivation lands it from its commits on the base.
 */
export const eventsOf = (
  task: Pick<ManifestTask, "id" | "model" | "reasoning">,
  status: TaskStatus,
  ran: boolean,
  gated: boolean,
  approver: Actor,
  ts: DateTime.Utc,
): ReadonlyArray<DemoEvent> => {
  const at = DateTime.formatIso(ts);
  const event = (actor: Actor, reached: DemoEvent["status"]): DemoEvent => ({
    actor,
    ...(reached === "running" && ran ? { model: task.model, reasoning: task.reasoning } : {}),
    status: reached,
    taskId: task.id,
    ts: at,
  });
  const finished = gated
    ? [
        event("orchestrator", "running"),
        event("orchestrator", "blocked_on_human"),
        event(approver, "done"),
      ]
    : [event("orchestrator", "running"), event("orchestrator", "done")];
  return Match.value(status).pipe(
    Match.when("pending", (): ReadonlyArray<DemoEvent> => []),
    Match.when("running", () => [event("orchestrator", "running")]),
    Match.when("failed", () => [event("orchestrator", "running"), event("orchestrator", "failed")]),
    Match.when("blocked_on_human", () => [
      event("orchestrator", "running"),
      event("orchestrator", "blocked_on_human"),
    ]),
    Match.orElse(() => finished),
  );
};

/** The latest time, or `fallback` when there is none. */
export const latest = (times: ReadonlyArray<DateTime.Utc>, fallback: DateTime.Utc): DateTime.Utc =>
  pipe(
    Array.sort(times, DateTime.Order),
    Array.last,
    Option.getOrElse(() => fallback),
  );

/** Where two texts first differ, as a line number and both lines, or none when they are equal. */
export const firstDifference = (expected: string, actual: string): Option.Option<string> => {
  const a = String.split(expected, "\n");
  const b = String.split(actual, "\n");
  return pipe(
    Array.range(0, Math.max(a.length, b.length) - 1),
    Array.findFirst((i) => a[i] !== b[i]),
    Option.map(
      (i) =>
        `line ${i + 1}: committed ${JSON.stringify(a[i] ?? "(end of file)")}, generated ${JSON.stringify(b[i] ?? "(end of file)")}`,
    ),
  );
};
