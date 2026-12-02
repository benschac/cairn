import { defaultConfig, type Config, TaskId, TaskStatus, TraceCommit } from "@prddd/contract";
import type {
  Event,
  StatusEvent,
  TaskEvent,
  HumanGate,
  Manifest,
  ManifestTask,
  Section,
  Sha,
  TraceTask,
  TraceWarning,
} from "@prddd/contract";
import {
  Array,
  DateTime,
  HashSet,
  Option,
  Predicate,
  Record,
  Schema,
  String,
  Struct,
  pipe,
} from "effect";
import { initialTransition, transition } from "xstate";
import type { SnapshotFrom } from "xstate";

import { EventOrder } from "./event-order.ts";
export { EventOrder } from "./event-order.ts";
import { attemptsFor } from "./attempts.ts";
import { gateOf } from "./gates.ts";
import { indexOf } from "./relation-index.ts";
import type { GateConfig, GateItem } from "./gates.ts";
import { isHuman, statusOf, stepOf, taskMachine } from "./task-machine.ts";

/**
 * A commit as git shows it: what the trace shows of it, its `Cairn-Task` trailer (`null` when it
 * has none), the task branch it was read from (`parent..branch`, `null` for a commit read only
 * from `baseBranch`, such as a squash merge), and whether `baseBranch` reaches it. One entry per
 * sha.
 */
export const GitCommit = TraceCommit.pipe(
  Schema.fieldsAssign({
    branch: Schema.NullOr(Schema.String),
    onBase: Schema.Boolean,
    taskId: Schema.NullOr(TaskId),
  }),
);
export type GitCommit = typeof GitCommit.Type;

/**
 * A manifest task as `derive` recomputes it: `status` is derived from the events and git, not the
 * manifest snapshot, `gate` is its effective gate, `commits` are the commits that carry its
 * trailer, oldest first, `events` are its events in the order they were folded, and `waiting`
 * says a task below it is `blocked_on_human`.
 */
export type DerivedTask = Omit<TraceTask, "usage">;

/** What `derive` returns: every manifest task in manifest order, and what the machine ignored. */
export interface Derived {
  readonly tasks: ReadonlyArray<DerivedTask>;
  readonly warnings: ReadonlyArray<TraceWarning>;
}

type Snapshot = SnapshotFrom<typeof taskMachine>;

const warning = (
  kind: TraceWarning["kind"],
  taskId: TaskId | null,
  message: string,
  sha: Sha | null = null,
): TraceWarning => ({ kind, message, sha, taskId });

const short = (sha: Sha): string => String.slice(0, 7)(sha);

const at = (event: Event): string => DateTime.formatIso(event.ts);

/** The warning for an event the machine ignored in `current`. */
const ignored = (event: StatusEvent, current: TaskStatus): TraceWarning =>
  event.status === "done" && current === "blocked_on_human" && !isHuman(event.actor)
    ? warning(
        "non-human-approval",
        event.taskId,
        `${event.taskId}: ${event.actor} reported done at ${at(event)}, but only a human: actor can approve a task in blocked_on_human`,
      )
    : warning(
        "illegal-transition",
        event.taskId,
        `${event.taskId}: ${event.status} from ${current} by ${event.actor} at ${at(event)} is not a transition; ignored`,
      );

interface Folded {
  readonly snapshot: Snapshot;
  readonly warnings: ReadonlyArray<TraceWarning>;
}

/**
 * A gated task lands from any status, but only `done` says a human approved it: a gated task
 * reaches `done` only through `approve`. A gated task that lands from anywhere else still lands,
 * with a warning that says how it landed and names the commit, or `null` for a `landed` line.
 */
const unapproved = (
  before: Snapshot,
  landing: string,
  sha: Sha | null,
): ReadonlyArray<TraceWarning> => {
  const current = statusOf(before);
  const { gated, task } = before.context;
  return gated && current !== "done"
    ? [
        warning(
          "landed-without-approval",
          task.id,
          `${task.id}: ${landing} while the task was ${current}, with no human approval; it landed`,
          sha,
        ),
      ]
    : [];
};

/**
 * One event through the machine. An event that leaves the status where it was is a warning, and so
 * is a `landed` line that lands a gated task no human approved.
 */
const step = (folded: Folded, event: StatusEvent): Folded => {
  return Option.match(stepOf(folded.snapshot, event), {
    onNone: () => ({
      snapshot: folded.snapshot,
      warnings: Array.append(folded.warnings, ignored(event, statusOf(folded.snapshot))),
    }),
    onSome: (snapshot) => ({
      snapshot,
      warnings:
        statusOf(snapshot) === "landed"
          ? Array.appendAll(
              folded.warnings,
              unapproved(folded.snapshot, `${event.actor} reported landed at ${at(event)}`, null),
            )
          : folded.warnings,
    }),
  });
};

/**
 * The task's effective gate: its own `humanGate` and what `gateOf` finds in the sections, the
 * config and the files its commits changed now. A gate the manifest records is never dropped.
 */
const effectiveGate = (
  task: ManifestTask,
  sections: ReadonlyArray<Section>,
  config: GateConfig,
  commits: ReadonlyArray<GitCommit>,
  items: ReadonlyArray<GateItem>,
): HumanGate => {
  const detected = gateOf(
    task,
    sections,
    config,
    Array.dedupe(Array.flatMap(commits, ({ files }) => files)),
    items,
  );
  return {
    reasons: Array.dedupe(Array.appendAll(task.humanGate.reasons, detected.reasons)),
    required: task.humanGate.required || detected.required,
  };
};

interface Walk {
  readonly next: Option.Option<TaskId>;
  readonly seen: HashSet.HashSet<TaskId>;
}

/**
 * Sends `land` when `baseBranch` reaches a commit that carries the task's trailer: its own commits
 * after a merge, or the commit a squash merge made. A task whose commits the manifest records with no
 * trailer lands when the base reaches all of its commits. Git alone finishes a task, so it lands whatever
 * its status; a gated task no human approved lands with a warning that names the commit.
 */
const landOn = (folded: Folded, commits: ReadonlyArray<GitCommit>): Folded =>
  pipe(
    // A commit with no trailer lands the task only when the base reaches every one of its commits:
    // a recorded commit from before the trailers says nothing about newer work on the branch.
    Array.findFirst(
      commits,
      ({ onBase, taskId }) =>
        onBase && (Predicate.isNotNull(taskId) || Array.every(commits, (commit) => commit.onBase)),
    ),
    Option.filter(() => statusOf(folded.snapshot) !== "landed"),
    Option.match({
      onNone: () => folded,
      onSome: ({ sha }) => ({
        snapshot: transition(taskMachine, folded.snapshot, { type: "land" })[0],
        warnings: Array.appendAll(
          folded.warnings,
          unapproved(folded.snapshot, `${short(sha)} reached the base branch`, sha),
        ),
      }),
    }),
  );

/** The trailers `spec.contract.trailers` requires: a task, a session and at least one section. */
const hasTrailers = (commit: GitCommit): boolean =>
  Predicate.isNotNull(commit.taskId) &&
  Predicate.isNotNull(commit.session) &&
  Array.isReadonlyArrayNonEmpty(commit.sections);

/**
 * What the commits say that the machine cannot: a commit on a task branch without its trailers, and
 * a trailer for a task the manifest does not have.
 */
const commitWarnings = (
  commit: GitCommit,
  byId: Record.ReadonlyRecord<string, ManifestTask>,
  byBranch: Record.ReadonlyRecord<string, ManifestTask>,
): ReadonlyArray<TraceWarning> =>
  Array.getSomes([
    pipe(
      Option.fromNullOr(commit.branch),
      Option.filter(() => !hasTrailers(commit)),
      Option.map((branch) =>
        warning(
          "missing-trailers",
          Option.getOrNull(Option.map(Record.get(byBranch, branch), ({ id }) => id)),
          `${short(commit.sha)} on ${branch} is missing Cairn-Task, Cairn-Session or Cairn-Section trailers`,
          commit.sha,
        ),
      ),
    ),
    pipe(
      Option.fromNullOr(commit.taskId),
      Option.filter((id) => !Record.has(byId, id)),
      Option.map((id) =>
        warning(
          "unknown-task",
          id,
          `${id}: ${short(commit.sha)} carries a Cairn-Task trailer for a task the manifest does not have`,
          commit.sha,
        ),
      ),
    ),
  ]);

/** The tasks below a task in its stack, nearest first. A parent cycle stops at the first repeat. */
const below = (
  byId: Record.ReadonlyRecord<string, ManifestTask>,
  task: ManifestTask,
): ReadonlyArray<TaskId> =>
  Array.unfold<Walk, TaskId>(
    { next: Option.fromNullOr(task.parent), seen: HashSet.make(task.id) },
    ({ next, seen }) =>
      pipe(
        next,
        Option.filter((id) => !HashSet.has(seen, id)),
        Option.map((id) => [
          id,
          {
            next: pipe(
              Record.get(byId, id),
              Option.flatMap((parent) => Option.fromNullOr(parent.parent)),
            ),
            seen: HashSet.add(seen, id),
          },
        ]),
      ),
  );

/**
 * Each task's commits, in the order `commits` lists them. A commit goes to the task its `Cairn-Task`
 * trailer names. One with no trailer stays with the task whose `commits` the manifest already
 * records it under, as long as the base branch reaches it, so work that predates the trailers keeps
 * its history; the first task to record a sha has it. `derive` and `prd link` both read it.
 */
export const commitsByTaskOf = (
  manifest: Manifest,
  commits: ReadonlyArray<GitCommit>,
): Record.ReadonlyRecord<string, ReadonlyArray<GitCommit>> => {
  const recordedFor = Record.fromEntries(
    Array.reverse(
      Array.flatMap(manifest.tasks, (task) =>
        Array.map(task.commits, (sha) => [sha, task.id] as const),
      ),
    ),
  );
  const ownerOf = (commit: GitCommit): Option.Option<TaskId> =>
    Option.orElse(Option.fromNullOr(commit.taskId), () =>
      commit.onBase ? Record.get(recordedFor, commit.sha) : Option.none(),
    );
  return Record.map(
    Array.groupBy(
      Array.getSomes(
        Array.map(commits, (commit) => Option.map(ownerOf(commit), (id) => ({ commit, id }))),
      ),
      ({ id }) => id,
    ),
    (owned) => Array.map(owned, ({ commit }) => commit),
  );
};

/** How a warning names an event: its status, its usage's purpose or its conflict action. */
const whatOf = (event: Event): string =>
  event.kind === "usage"
    ? `${event.purpose} usage`
    : event.kind === "conflict"
      ? `${event.action} conflict`
      : event.status;

/**
 * Recomputes every task from scratch (see `spec.status.derivation`). Commits are grouped by their
 * `Cairn-Task` trailer, and a commit with none that the base branch reaches stays with the task the
 * manifest records it under. The files they change join the task's effective gate. Each task's
 * events are sorted with `EventOrder` and folded through the task machine under that gate, then
 * `land` is sent when `baseBranch` reaches a commit with its trailer, whatever the status. What the
 * machine ignores, an event or trailer for a task the manifest does not have, a commit on a task
 * branch without trailers and a gated task that landed without approval are warnings, never errors. A `pending` task with a
 * `blocked_on_human` task below it is `waiting`. Whether a task can start, what it waits on and
 * what waits on it come from the relation index over the derived statuses. `items` are the list items of the PRD, which gate a task that names or implements a human one.
 */
export const derive = (
  manifest: Manifest,
  sections: ReadonlyArray<Section>,
  config: GateConfig & Partial<Pick<Config, "attempts" | "routing">>,
  events: ReadonlyArray<Event>,
  commits: ReadonlyArray<GitCommit>,
  items: ReadonlyArray<GateItem> = [],
): Derived => {
  const sorted = Array.sort(events, EventOrder);
  const byTask = Array.groupBy(
    Array.filter(sorted, (event) => event.kind !== "usage"),
    (event) => event.taskId,
  );
  const byActivity = Array.groupBy(events, (event) => event.taskId);
  const commitsByTask = commitsByTaskOf(manifest, commits);
  const folded = Array.map(manifest.tasks, (task) => {
    const own = Option.getOrElse(Record.get(byTask, task.id), (): ReadonlyArray<TaskEvent> => []);
    // `Git.log` lists commits newest first. A task's own go on oldest first: the code view's range
    // runs from the first one's parent to the last one, and the manifest snapshot keeps that order.
    const ownCommits = Array.reverse(
      Option.getOrElse(Record.get(commitsByTask, task.id), (): ReadonlyArray<GitCommit> => []),
    );
    const gate = effectiveGate(task, sections, config, ownCommits, items);
    const activity = attemptsFor(
      Option.getOrElse(Record.get(byActivity, task.id), (): ReadonlyArray<Event> => []),
      config.routing?.catalog ?? defaultConfig.routing.catalog,
      config.attempts ?? defaultConfig.attempts,
      task,
      gate.required,
    );
    const result = landOn(
      Array.reduce(
        Array.sort(activity.accepted, EventOrder),
        {
          snapshot: initialTransition(taskMachine, { gated: gate.required, task })[0],
          warnings: Array.map(activity.pastLimit, (event) =>
            warning(
              "past-limit",
              task.id,
              `A running event at ${at(event)} exceeded the task attempt limit.`,
            ),
          ),
        },
        step,
      ),
      ownCommits,
    );
    return { commits: ownCommits, events: own, gate, task, result, activity };
  });
  const statuses = Record.fromIterableWith(folded, ({ result, task }) => [
    task.id,
    statusOf(result.snapshot),
  ]);
  const byId = Record.fromIterableBy(manifest.tasks, (task) => task.id);
  const isBlocked = (id: TaskId) =>
    Option.exists(Record.get(statuses, id), (status) => status === "blocked_on_human");
  const byBranch = Record.fromIterableBy(manifest.tasks, (task) => task.branch);
  const index = indexOf({ tasks: manifest.tasks });
  const derivedStatusOf = (id: TaskId): TaskStatus =>
    Option.getOrElse(Record.get(statuses, id), (): TaskStatus => "pending");
  const tasks = Array.map(
    folded,
    ({ commits: own, events: lines, gate, result, task, activity }): DerivedTask => {
      const status = statusOf(result.snapshot);
      return Struct.assign(task, {
        commits: Array.map(own, (commit) => Struct.omit(commit, ["branch", "onBase", "taskId"])),
        events: lines,
        attempts: activity.attempts,
        usageEvents: activity.usageEvents,
        terminal: activity.terminal && status === "failed",
        gate,
        statements: [],
        status,
        waiting: status === "pending" && Array.some(below(byId, task), isBlocked),
        canStart: index.canStart(task.id, derivedStatusOf),
        waitsOn: index.waitsOn(task.id, derivedStatusOf),
        waitedOnBy: index.waitedOnBy(task.id, derivedStatusOf),
      });
    },
  );
  const unknown = Array.map(
    Array.filter(sorted, (event) => !Record.has(byId, event.taskId)),
    (event) =>
      warning(
        "unknown-task",
        event.taskId,
        `${event.taskId}: ${whatOf(event)} at ${at(event)} is for a task the manifest does not have`,
      ),
  );
  return {
    tasks,
    warnings: Array.flatten([
      Array.flatMap(folded, ({ result }) => result.warnings),
      unknown,
      Array.flatMap(commits, (commit) => commitWarnings(commit, byId, byBranch)),
    ]),
  };
};
