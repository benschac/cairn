import { defaultConfig, type Config, TaskId, TaskStatus, TraceCommit } from "@prddd/contract";
import type {
  Backfill,
  Event,
  StatusEvent,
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
 * sha. `malformedSession` is the value of a `Cairn-Session` trailer that is not a session id, and
 * absent when the commit has none: an absent session is allowed, a malformed one is a warning.
 */
export const GitCommit = TraceCommit.pipe(
  Schema.fieldsAssign({
    branch: Schema.NullOr(Schema.String),
    malformedSession: Schema.optionalKey(Schema.String),
    onBase: Schema.Boolean,
    taskId: Schema.NullOr(TaskId),
  }),
);
export type GitCommit = typeof GitCommit.Type;

/**
 * A manifest task as `derive` recomputes it: `status` is derived from the events and git, not the
 * manifest snapshot, `gate` is its effective gate, `commits` are the commits that carry its
 * trailer or that the backfill gives it, oldest first, and only the ones the base reaches once it
 * reaches one, `events` are its events in the order they were folded, and `waiting` says a task
 * below it is `blocked_on_human`.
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
 * reaches `done` only through `approve`. A gated task the base branch reaches from anywhere else
 * still lands, with a warning that names the commit that reached it.
 */
const unapproved = (before: Snapshot, sha: Sha): ReadonlyArray<TraceWarning> => {
  const current = statusOf(before);
  const { gated, task } = before.context;
  return gated && current !== "done"
    ? [
        warning(
          "landed-without-approval",
          task.id,
          `${task.id}: ${short(sha)} reached the base branch while the task was ${current}, with no human approval; it landed`,
          sha,
        ),
      ]
    : [];
};

/** One event through the machine. An event that leaves the status where it was is a warning. */
const step = (folded: Folded, event: StatusEvent): Folded =>
  Option.match(stepOf(folded.snapshot, event), {
    onNone: () => ({
      snapshot: folded.snapshot,
      warnings: Array.append(folded.warnings, ignored(event, statusOf(folded.snapshot))),
    }),
    onSome: (snapshot) => ({ snapshot, warnings: folded.warnings }),
  });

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
 * Sends `land` when `baseBranch` reaches one of the task's own commits, by trailer or by backfill:
 * its commits after a merge, the commit a squash merge made, or a commit from before the trailers.
 * Git alone finishes a task, so it lands whatever its status; a gated task no human approved lands
 * with a warning that names the commit.
 */
const landOn = (folded: Folded, commits: ReadonlyArray<GitCommit>): Folded =>
  pipe(
    Array.findFirst(commits, ({ onBase }) => onBase),
    Option.filter(() => statusOf(folded.snapshot) !== "landed"),
    Option.match({
      onNone: () => folded,
      onSome: ({ sha }) => ({
        snapshot: transition(taskMachine, folded.snapshot, { type: "land" })[0],
        warnings: Array.appendAll(folded.warnings, unapproved(folded.snapshot, sha)),
      }),
    }),
  );

/** The trailers `spec.contract.trailers` requires: a task and at least one section. The session is optional. */
const hasTrailers = (commit: GitCommit): boolean =>
  Predicate.isNotNull(commit.taskId) && Array.isReadonlyArrayNonEmpty(commit.sections);

/**
 * What the commits say that the machine cannot: a commit on a task branch without its trailers, a
 * `Cairn-Session` trailer that is not a session id, a trailer for a task the manifest does not
 * have, and a backfill entry for one.
 */
const commitWarnings = (
  commit: GitCommit,
  backfill: Backfill,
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
          `${short(commit.sha)} on ${branch} is missing Cairn-Task or Cairn-Section trailers`,
          commit.sha,
        ),
      ),
    ),
    Option.map(Option.fromUndefinedOr(commit.malformedSession), (value) =>
      warning(
        "missing-trailers",
        Option.getOrNull(
          Option.orElse(Option.fromNullOr(commit.taskId), () =>
            pipe(
              Option.fromNullOr(commit.branch),
              Option.flatMap((branch) => Record.get(byBranch, branch)),
              Option.map(({ id }) => id),
            ),
          ),
        ),
        `${short(commit.sha)} has a Cairn-Session trailer that is not a session id: ${value}`,
        commit.sha,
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
    pipe(
      backfilledOf(backfill, commit),
      Option.filter((id) => !Record.has(byId, id)),
      Option.map((id) =>
        warning(
          "unknown-task",
          id,
          `${id}: backfill.json names ${short(commit.sha)} for a task the manifest does not have`,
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
 * The task `backfill` names for a commit with no `Cairn-Task` trailer that the base branch reaches:
 * work from before the trailers. None for any other commit, so a trailer always wins.
 */
const backfilledOf = (backfill: Backfill, commit: GitCommit): Option.Option<TaskId> =>
  Predicate.isNull(commit.taskId) && commit.onBase
    ? Record.get(backfill.commits, commit.sha)
    : Option.none();

/**
 * A landed task's commits are the ones the base reaches. `Git.log` also reads task branches that
 * still exist, and after a restack a stale branch keeps superseded copies of the task's commits
 * with the same trailer; once the base reaches one of the task's commits, those copies are not its
 * history. A task the base does not reach keeps every commit of its branches.
 */
const landedOnly = (owned: ReadonlyArray<GitCommit>): ReadonlyArray<GitCommit> =>
  Array.some(owned, ({ onBase }) => onBase) ? Array.filter(owned, ({ onBase }) => onBase) : owned;

/**
 * Each task's commits, in the order `commits` lists them. A commit goes to the task its `Cairn-Task`
 * trailer names. One with no trailer goes to the task `backfill` names for it, as long as the base
 * branch reaches it, so work that predates the trailers keeps its history. Once the base reaches
 * one of a task's commits, its commits are only the ones the base reaches (`landedOnly`). `derive`
 * and `prd link` both read it, so the status, the gate's files and a link's commits agree.
 */
export const commitsByTaskOf = (
  backfill: Backfill,
  commits: ReadonlyArray<GitCommit>,
): Record.ReadonlyRecord<string, ReadonlyArray<GitCommit>> => {
  const ownerOf = (commit: GitCommit): Option.Option<TaskId> =>
    Option.orElse(Option.fromNullOr(commit.taskId), () => backfilledOf(backfill, commit));
  return Record.map(
    Array.groupBy(
      Array.getSomes(
        Array.map(commits, (commit) => Option.map(ownerOf(commit), (id) => ({ commit, id }))),
      ),
      ({ id }) => id,
    ),
    (owned) => landedOnly(Array.map(owned, ({ commit }) => commit)),
  );
};

/**
 * Recomputes every task from scratch (see `spec.status.derivation`). Commits are grouped by their
 * `Cairn-Task` trailer, and a commit with none that the base branch reaches goes to the task
 * `backfill` names for it; the manifest's `commits` are not read. The files they change join the
 * task's effective gate. Each task's events are sorted with `EventOrder` and folded through the task
 * machine under that gate, then `land` is sent when `baseBranch` reaches one of the task's commits,
 * whatever the status. What the machine ignores, an event, trailer or backfill entry for a task the
 * manifest does not have, a commit on a task branch without trailers and a gated task that landed
 * without approval are warnings, never errors. A `pending` task with a
 * `blocked_on_human` task below it is `waiting`. Whether a task can start, what it waits on and
 * what waits on it come from the relation index over the derived statuses. `items` are the list items of the PRD, which gate a task that names or implements a human one.
 */
export const derive = (
  manifest: Manifest,
  sections: ReadonlyArray<Section>,
  config: GateConfig & Partial<Pick<Config, "attempts" | "routing">>,
  events: ReadonlyArray<Event>,
  commits: ReadonlyArray<GitCommit>,
  backfill: Backfill,
  items: ReadonlyArray<GateItem> = [],
): Derived => {
  const sorted = Array.sort(events, EventOrder);
  const byTask = Array.groupBy(
    Array.filter(sorted, (event) => event.kind !== "usage"),
    (event) => event.taskId,
  );
  const byActivity = Array.groupBy(events, (event) => event.taskId);
  const commitsByTask = commitsByTaskOf(backfill, commits);
  const folded = Array.map(manifest.tasks, (task) => {
    const own = Option.getOrElse(Record.get(byTask, task.id), (): ReadonlyArray<StatusEvent> => []);
    // `Git.log` lists commits newest first. A task's own go on oldest first, the order the code
    // view draws their patches in.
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
        commits: Array.map(own, (commit) =>
          Struct.omit(commit, ["branch", "malformedSession", "onBase", "taskId"]),
        ),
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
        `${event.taskId}: ${event.kind === "usage" ? event.purpose + " usage" : event.status} at ${at(event)} is for a task the manifest does not have`,
      ),
  );
  return {
    tasks,
    warnings: Array.flatten([
      Array.flatMap(folded, ({ result }) => result.warnings),
      unknown,
      Array.flatMap(commits, (commit) => commitWarnings(commit, backfill, byId, byBranch)),
    ]),
  };
};
