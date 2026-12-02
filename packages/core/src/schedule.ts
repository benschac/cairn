import { TraceTask } from "@prddd/contract";
import type {
  ConflictsConfig,
  LandingOrder,
  Notice,
  NoticeLines,
  Schedule,
  ScheduledTask,
  TaskId,
} from "@prddd/contract";
import { Array, HashSet, Number, Option, Order, Record, Result, Struct, pipe } from "effect";

import { historyOf, scoreOf } from "./conflicts.ts";
import type { ChangedFiles, Reason, Score, ScoreConfig } from "./conflicts.ts";
import { indexOf } from "./relation-index.ts";
import { TaskIdOrder, stacksOf } from "./stacks.ts";
import type { Stack } from "./stacks.ts";

/**
 * A hunk of a task's diff against the base, in lines of the base version: lines `start` to
 * `start + count - 1`. A hunk that only adds lines has `count` 0 and adds them after line `start`.
 */
export interface Hunk {
  readonly start: number;
  readonly count: number;
}

/** What a task's diff does to one file: its hunks, and how many lines it adds and removes. */
export interface FilePatch {
  readonly file: string;
  readonly hunks: ReadonlyArray<Hunk>;
  readonly added: number;
  readonly removed: number;
}

/** A task's diff against the base as `Git.patch` reads it, one entry per changed file. */
export type Patch = ReadonlyArray<FilePatch>;

/** The score of a pair of tasks; none for a pair that never runs together. */
export type Scores = (a: TaskId, b: TaskId) => Option.Option<Score>;

/** What git says of the running tasks, read by the CLI for `scheduleOf`. */
export interface Live {
  /** The commits `Git.history` reads from the base branch, for the conflict scores. */
  readonly history: ReadonlyArray<ChangedFiles>;
  /** Each running task's changed files, from `Git.changedFiles`. */
  readonly changed: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Each running task's diff, from `Git.patch`. */
  readonly patches: Readonly<Record<string, Patch>>;
}

/** Nothing read from git: every task scores on its planned files and no task has a diff. */
export const noLive: Live = { changed: {}, history: [], patches: {} };

/** The part of a task the schedule reads. A `TraceTask` fits. */
export const ScheduleTask = TraceTask.mapFields(
  Struct.pick(["canStart", "dependsOn", "files", "id", "parent", "specSections", "status"]),
);
export type ScheduleTask = typeof ScheduleTask.Type;

const FINISHED: ReadonlyArray<TraceTask["status"]> = ["done", "landed"];

const isFinished = (task: Pick<ScheduleTask, "status">) => Array.contains(FINISHED, task.status);

const isRunning = (task: Pick<ScheduleTask, "status">) => task.status === "running";

/**
 * The scores `scheduleOf` reads (see `spec.planning.conflict-scores`): `scoreOf` over the
 * history, where the files git says a task changed replace its planned ones once `changed` has them:
 * from the time it runs.
 */
export const scoresOf = (
  tasks: ReadonlyArray<ScheduleTask>,
  live: Pick<Live, "changed" | "history">,
  config: ScoreConfig,
): Scores => {
  const index = indexOf({ tasks });
  const history = historyOf(live.history);
  const byId = Record.fromIterableBy(tasks, (task) => task.id);
  const filesOf = (id: TaskId): ReadonlyArray<string> =>
    Option.match(Record.get(live.changed, id), {
      onNone: () =>
        Option.match(Record.get(byId, id), { onNone: () => [], onSome: Struct.get("files") }),
      onSome: (files) => files,
    });
  return (a, b) => scoreOf(index, a, b, filesOf, history, config);
};

interface Against {
  readonly other: TaskId;
  readonly score: Score;
}

/** Highest score first, then the other task by ID. */
const againstOrder: Order.Order<Against> = Order.combineAll([
  Order.mapInput(Order.flip(Order.Number), ({ score }: Against) => score.score),
  Order.mapInput(TaskIdOrder, ({ other }: Against) => other),
]);

/** The task of `others` that `task` scores highest above 0 against, with the score. */
const highestOf = (
  scores: Scores,
  task: TaskId,
  others: ReadonlyArray<TaskId>,
): Option.Option<Against> =>
  Array.head(
    Array.sort(
      Array.filterMap(others, (other) =>
        other === task
          ? Result.failVoid
          : Option.match(
              Option.filter(scores(task, other), ({ score }) => score > 0),
              {
                onNone: () => Result.failVoid,
                onSome: (score) => Result.succeed({ other, score }),
              },
            ),
      ),
      againstOrder,
    ),
  );

/** Not held first, then the lowest score, then by ID. */
const readyOrder: Order.Order<ScheduledTask> = Order.combineAll([
  Order.mapInput(Order.Boolean, ({ hold }: ScheduledTask) => hold),
  Order.mapInput(Order.Number, ({ score }: ScheduledTask) => score),
  Order.mapInput(TaskIdOrder, ({ task }: ScheduledTask) => task),
]);

/** The lines of the base a hunk touches: a pure insertion touches the lines on either side of it. */
const spanOf = ({ count, start }: Hunk): readonly [number, number] =>
  count === 0 ? [start, start + 1] : [start, start + count - 1];

const meets = ([a1, a2]: readonly [number, number], [b1, b2]: readonly [number, number]) =>
  a1 <= b2 && b1 <= a2;

/** Overlapping ranges joined into one, in line order. */
const mergedOf = (
  ranges: ReadonlyArray<readonly [number, number]>,
): ReadonlyArray<readonly [number, number]> =>
  Array.reduce(
    Array.sort(
      ranges,
      Order.combine(
        Order.mapInput(Order.Number, ([from]: readonly [number, number]) => from),
        Order.mapInput(Order.Number, ([, to]: readonly [number, number]) => to),
      ),
    ),
    Array.empty<readonly [number, number]>(),
    (merged, range) =>
      Option.match(Array.last(merged), {
        onNone: () => [range],
        onSome: ([from, to]) => {
          const [, end] = range;
          return meets([from, to], range)
            ? Array.append(Array.dropRight(merged, 1), [from, Number.max(to, end)] as const)
            : Array.append(merged, range);
        },
      }),
  );

/**
 * The lines of the base version of each file that both patches change, by file: where a hunk of one
 * overlaps a hunk of the other, the lines both touch.
 */
const overlapsOf = (a: Patch, b: Patch): ReadonlyArray<NoticeLines> => {
  const byFile = Record.fromIterableBy(b, ({ file }) => file);
  return pipe(
    Array.sort(
      a,
      Order.mapInput(Order.String, ({ file }: FilePatch) => file),
    ),
    Array.flatMap(({ file, hunks }) =>
      Option.match(Record.get(byFile, file), {
        onNone: () => [],
        onSome: (other) =>
          Array.map(
            mergedOf(
              Array.flatMap(hunks, (x) => {
                const [fromX, toX] = spanOf(x);
                return Array.filterMap(other.hunks, (y) => {
                  const [fromY, toY] = spanOf(y);
                  return meets([fromX, toX], [fromY, toY])
                    ? Result.succeed([
                        Number.max(1, Number.max(fromX, fromY)),
                        Number.max(1, Number.min(toX, toY)),
                      ] as const)
                    : Result.failVoid;
                });
              }),
            ),
            ([from, to]): NoticeLines => ({ file, from, to }),
          ),
      }),
    ),
  );
};

/** What decides which of two stacks lands first. */
interface Landing {
  readonly stack: Stack;
  readonly unfinished: ReadonlyArray<TaskId>;
  readonly lines: number;
}

/** Fewer unfinished tasks first, then fewer changed lines, then the lower number. */
const landingOrder: Order.Order<Landing> = Order.combineAll([
  Order.mapInput(Order.Number, ({ unfinished }: Landing) => Array.length(unfinished)),
  Order.mapInput(Order.Number, ({ lines }: Landing) => lines),
  Order.mapInput(Order.Number, ({ stack }: Landing) => stack.number),
]);

/** The files a score names, each once, in path order; a generated file counts for nothing and is left out. */
const filesOf = (score: Score): ReadonlyArray<string> =>
  Array.sort(
    Array.dedupe(
      Array.flatMap(
        Array.filter(score.reasons, ({ weight }: Reason) => weight > 0),
        (reason: Reason): ReadonlyArray<string> =>
          Array.appendAll([reason.file], Array.fromNullishOr(reason.other)),
      ),
    ),
    Order.String,
  );

/**
 * What the orchestrator starts next, what it tells running agents and the order stacks land in (see
 * `spec.orchestrator-adapter.conflict-aware-running`). Pure.
 *
 * - `ready` is every task that can start, with its highest score against a running task and that
 *   task, held when the score is at or above `high`; sorted not held first, then lowest score,
 *   then by ID.
 * - `notices` are the pairs of running tasks whose hunks in `patches` change overlapping lines of
 *   the same file on its base version. `first` is the task whose stack lands first.
 * - `landing` orders each pair of stacks whose unfinished tasks score at or above `high`: the
 *   stack with fewer unfinished tasks lands first, then the one with fewer changed lines in
 *   `patches`, then the lower number.
 */
export const scheduleOf = (
  trace: { readonly tasks: ReadonlyArray<ScheduleTask> },
  scores: Scores,
  patches: Readonly<Record<string, Patch>>,
  config: Pick<ConflictsConfig, "high">,
): Schedule => {
  const running = Array.sort(
    Array.filterMap(trace.tasks, (task) =>
      isRunning(task) ? Result.succeed(task.id) : Result.failVoid,
    ),
    TaskIdOrder,
  );
  const ready = Array.sort(
    Array.filterMap(trace.tasks, (task) =>
      task.canStart
        ? Result.succeed(
            Option.match(highestOf(scores, task.id, running), {
              onNone: (): ScheduledTask => ({
                against: null,
                hold: false,
                score: 0,
                task: task.id,
              }),
              onSome: ({ other, score }): ScheduledTask => ({
                against: other,
                hold: score.score >= config.high,
                score: score.score,
                task: task.id,
              }),
            }),
          )
        : Result.failVoid,
    ),
    readyOrder,
  );
  const unfinished = HashSet.fromIterable(
    Array.filterMap(trace.tasks, (task) =>
      isFinished(task) ? Result.failVoid : Result.succeed(task.id),
    ),
  );
  const patchOf = (id: TaskId): Patch => Option.getOrElse(Record.get(patches, id), () => []);
  const landings = Array.map(stacksOf(trace.tasks), (stack): Landing => {
    const ids = Array.sort(Record.keys(stack.cells), TaskIdOrder);
    return {
      lines: Number.sumAll(
        Array.flatMap(ids, (id) => Array.map(patchOf(id), ({ added, removed }) => added + removed)),
      ),
      stack,
      unfinished: Array.filter(ids, (id) => HashSet.has(unfinished, id)),
    };
  });
  const landingOf = (id: TaskId): Option.Option<Landing> =>
    Array.findFirst(landings, ({ stack }) => Record.has(stack.cells, id));
  const firstOf = (a: TaskId, b: TaskId): TaskId =>
    Option.match(Option.all([landingOf(a), landingOf(b)]), {
      onNone: () => Order.min(TaskIdOrder)(a, b),
      onSome: ([ofA, ofB]) => {
        const order = landingOrder(ofA, ofB);
        return order < 0 ? a : order > 0 ? b : Order.min(TaskIdOrder)(a, b);
      },
    });
  const notices = Array.filterMap(
    Array.flatMap(running, (a, at) =>
      Array.map(Array.drop(running, at + 1), (b) => [a, b] as const),
    ),
    ([a, b]) => {
      const lines = overlapsOf(patchOf(a), patchOf(b));
      return Array.isReadonlyArrayEmpty(lines)
        ? Result.failVoid
        : Result.succeed<Notice>({
            files: Array.dedupe(Array.map(lines, ({ file }) => file)),
            first: firstOf(a, b),
            lines,
            tasks: [a, b],
          });
    },
  );
  const open = Array.filter(landings, ({ unfinished: left }) =>
    Array.isReadonlyArrayNonEmpty(left),
  );
  const landing = Array.sort(
    Array.filterMap(
      Array.flatMap(open, (a, at) => Array.map(Array.drop(open, at + 1), (b) => [a, b] as const)),
      ([a, b]) =>
        Option.match(
          Array.head(
            Array.sort(
              Array.flatMap(a.unfinished, (task) =>
                Option.toArray(highestOf(scores, task, b.unfinished)),
              ),
              againstOrder,
            ),
          ),
          {
            onNone: () => Result.failVoid,
            onSome: ({ score }) => {
              if (score.score < config.high) {
                return Result.failVoid;
              }
              const [first, second] = landingOrder(a, b) <= 0 ? [a, b] : [b, a];
              return Result.succeed<LandingOrder>({
                files: filesOf(score),
                first: first.stack.number,
                second: second.stack.number,
              });
            },
          },
        ),
    ),
    Order.combine(
      Order.mapInput(Order.Number, ({ first }: LandingOrder) => first),
      Order.mapInput(Order.Number, ({ second }: LandingOrder) => second),
    ),
  );
  return { landing, notices, ready };
};

/** What the orchestrator does with free agents: the tasks it starts, and the held ones it passed over. */
export interface Starts {
  readonly start: ReadonlyArray<TaskId>;
  /** Held tasks passed over for a task without a hold: each gets a `hold` event. */
  readonly held: ReadonlyArray<ScheduledTask>;
}

/**
 * The orchestrator fills `free` agents from the top of `ready`. A held task sorts after every task
 * that is not, so it starts only when no task without `hold` is left, and no agent sits idle only
 * to avoid a risk.
 */
export const startsOf = (schedule: Pick<Schedule, "ready">, free: number): Starts => {
  const [started, left] = Array.splitAt(schedule.ready, Number.max(0, free));
  // A held task waits behind another only when one without a hold took the agent.
  return {
    held: Array.some(started, ({ hold }) => !hold) ? Array.filter(left, ({ hold }) => hold) : [],
    start: Array.map(started, ({ task }) => task),
  };
};

const rangeText = ({ from, to }: NoticeLines) => (from === to ? `${from}` : `${from}–${to}`);

/**
 * The message the orchestrator sends both agents of a notice:
 * `t15 also changes packages/core/src/lint.ts lines 40–62. t12 lands first; restack onto it as soon as it lands.`
 */
export const formatNotice = (notice: Notice): string => {
  const [a, b] = notice.tasks;
  const second = a === notice.first ? b : a;
  const where = Array.map(notice.files, (file) => {
    const ranges = Array.filter(notice.lines, (lines) => lines.file === file);
    const single = Array.match(ranges, {
      onEmpty: () => false,
      onNonEmpty: ([only, ...rest]) => Array.isReadonlyArrayEmpty(rest) && only.from === only.to,
    });
    return Array.isReadonlyArrayEmpty(ranges)
      ? file
      : `${file} ${single ? "line" : "lines"} ${Array.join(Array.map(ranges, rangeText), ", ")}`;
  });
  return `${second} also changes ${Array.join(where, " and ")}. ${notice.first} lands first; restack onto it as soon as it lands.`;
};

/** How `prd status` words a landing order: `land stack 12 before stack 9 (shares packages/core/src/lint.ts)`. */
export const formatLanding = (order: LandingOrder): string =>
  Array.match(order.files, {
    onEmpty: () => `land stack ${order.first} before stack ${order.second}`,
    onNonEmpty: (files) =>
      `land stack ${order.first} before stack ${order.second} (shares ${Array.join(files, ", ")})`,
  });
