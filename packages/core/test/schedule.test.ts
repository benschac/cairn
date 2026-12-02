import { SpecSectionId, TaskId, TaskStatus, defaultConfig } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Option, Order, Record, Schema } from "effect";

import { formatLanding, formatNotice, scheduleOf, scoresOf, startsOf } from "../src/schedule.ts";
import type { Live, Patch, ScheduleTask } from "../src/schedule.ts";
import { TaskIdOrder } from "../src/stacks.ts";

const config = defaultConfig.conflicts;
const SECTION = SpecSectionId.make("spec.orchestrator-adapter.conflict-aware-running");

const task = (
  id: string,
  status: TaskStatus,
  files: ReadonlyArray<string>,
  parent: string | null = null,
): ScheduleTask => ({
  canStart: status === "pending",
  dependsOn: Array.map(Option.toArray(Option.fromNullOr(parent)), (each) => TaskId.make(each)),
  files,
  id: TaskId.make(id),
  parent: Option.getOrNull(Option.map(Option.fromNullOr(parent), (each) => TaskId.make(each))),
  specSections: [SECTION],
  status,
});

const noGit: Live = { changed: {}, history: [], patches: {} };

const schedule = (tasks: ReadonlyArray<ScheduleTask>, live: Live = noGit) =>
  scheduleOf({ tasks }, scoresOf(tasks, live, config), live.patches, config);

/** One hunk of `count` base lines from `start`, changed in place. */
const hunk = (file: string, start: number, count: number): Patch => [
  { added: count, file, hunks: [{ count, start }], removed: count },
];

it("a ready task that shares no files with the running one goes first, and the orchestrator starts it", () => {
  const tasks = [
    task("t1", "running", ["src/lint.ts"]),
    task("t2", "pending", ["src/lint.ts"]),
    task("t3", "pending", ["src/view.ts"]),
  ];
  const { ready } = schedule(tasks);
  expect(ready).toStrictEqual([
    { against: null, hold: false, score: 0, task: "t3" },
    { against: "t1", hold: true, score: 0.5, task: "t2" },
  ]);
  const starts = startsOf({ ready }, 1);
  expect(starts.start).toStrictEqual(["t3"]);
  expect(Array.map(starts.held, ({ task: held }) => held)).toStrictEqual(["t2"]);
});

it("with one free agent and only held tasks ready, a held task starts", () => {
  const tasks = [
    task("t1", "running", ["src/lint.ts"]),
    task("t2", "pending", ["src/lint.ts"]),
    task("t3", "pending", ["src/lint.ts", "src/view.ts"]),
  ];
  const { ready } = schedule(tasks);
  expect(Array.every(ready, ({ hold }) => hold)).toBe(true);
  expect(startsOf({ ready }, 1)).toStrictEqual({ held: [], start: ["t2"] });
  expect(startsOf({ ready }, 0)).toStrictEqual({ held: [], start: [] });
});

it("a running task's changed files replace its planned ones", () => {
  const tasks = [
    task("t1", "running", ["src/lint.ts"]),
    task("t2", "pending", ["src/lint.ts"]),
    task("t3", "pending", ["src/view.ts"]),
  ];
  const live: Live = { changed: { t1: ["src/view.ts"] }, history: [], patches: {} };
  expect(Array.map(schedule(tasks, live).ready, ({ hold, task: id }) => [id, hold])).toStrictEqual([
    ["t2", false],
    ["t3", true],
  ]);
});

it("two running tasks whose hunks overlap get one notice naming both tasks and the file", () => {
  const tasks = [
    task("t12", "running", ["packages/core/src/lint.ts"]),
    task("t13", "pending", [], "t12"),
    task("t15", "running", ["packages/core/src/lint.ts"]),
  ];
  const live: Live = {
    changed: {},
    history: [],
    patches: {
      t12: hunk("packages/core/src/lint.ts", 40, 10),
      t15: Array.appendAll(hunk("packages/core/src/lint.ts", 45, 18), hunk("README.md", 1, 1)),
    },
  };
  const { notices } = schedule(tasks, live);
  expect(notices).toStrictEqual([
    {
      files: ["packages/core/src/lint.ts"],
      first: "t15",
      lines: [{ file: "packages/core/src/lint.ts", from: 45, to: 49 }],
      tasks: ["t12", "t15"],
    },
  ]);
  expect(Array.map(notices, formatNotice)).toStrictEqual([
    "t12 also changes packages/core/src/lint.ts lines 45–49. t15 lands first; restack onto it as soon as it lands.",
  ]);
});

it("hunks of the same file that do not overlap give no notice", () => {
  const tasks = [task("t1", "running", ["a.ts"]), task("t2", "running", ["a.ts"])];
  const live: Live = {
    changed: {},
    history: [],
    patches: { t1: hunk("a.ts", 1, 5), t2: hunk("a.ts", 20, 5) },
  };
  expect(schedule(tasks, live).notices).toStrictEqual([]);
});

it("of two stacks that score high, the one with fewer unfinished tasks lands first", () => {
  const tasks = [
    task("t1", "pending", ["src/lint.ts"]),
    task("t2", "pending", ["src/other.ts"], "t1"),
    task("t3", "pending", ["src/lint.ts"]),
    task("t4", "done", ["src/done.ts"]),
  ];
  const { landing } = schedule(tasks);
  expect(landing).toStrictEqual([{ files: ["src/lint.ts"], first: 2, second: 1 }]);
  expect(Array.map(landing, formatLanding)).toStrictEqual([
    "land stack 2 before stack 1 (shares src/lint.ts)",
  ]);
});

const File = Schema.Literals(["a.ts", "b.ts", "c.ts", "src/index.ts", "pnpm-lock.yaml"]);
const Generated = Schema.Array(
  Schema.Struct({
    status: TaskStatus,
    canStart: Schema.Boolean,
    files: Schema.Array(File).check(Schema.isMaxLength(3)),
    /** How many tasks back its parent is: 0 for none. */
    parentBack: Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 0 })),
    hunk: Schema.Int.check(Schema.isBetween({ maximum: 30, minimum: 1 })),
  }),
).check(Schema.isMaxLength(10));

const tasksOf = (generated: typeof Generated.Type): ReadonlyArray<ScheduleTask> =>
  Array.map(generated, (each, at) => {
    const parent = at - each.parentBack;
    return {
      canStart: each.canStart,
      dependsOn: each.parentBack > 0 && parent >= 0 ? [TaskId.make(`t${parent + 1}`)] : [],
      files: each.files,
      id: TaskId.make(`t${at + 1}`),
      parent: each.parentBack > 0 && parent >= 0 ? TaskId.make(`t${parent + 1}`) : null,
      specSections: [SECTION],
      status: each.status,
    };
  });

const liveOf = (generated: typeof Generated.Type): Live => ({
  changed: {},
  history: [],
  patches: Record.fromEntries(
    Array.map(generated, (each, at) => [
      `t${at + 1}`,
      Array.map(each.files, (file) => ({
        added: each.hunk,
        file,
        hunks: [{ count: 3, start: each.hunk }],
        removed: 0,
      })),
    ]),
  ),
});

it.prop("ready holds exactly the tasks that can start, each once", [Generated], ([generated]) => {
  const tasks = tasksOf(generated);
  const ready = Array.map(schedule(tasks, liveOf(generated)).ready, ({ task: id }) => id);
  expect(Array.sort(ready, TaskIdOrder)).toStrictEqual(
    Array.sort(
      Array.map(
        Array.filter(tasks, (each) => each.canStart),
        (each) => each.id,
      ),
      TaskIdOrder,
    ),
  );
});

it.prop(
  "ready puts every held task after every task that is not, and lower scores first",
  [Generated],
  ([generated]) => {
    const { ready } = schedule(tasksOf(generated), liveOf(generated));
    const order = Order.combine(
      Order.mapInput(Order.Boolean, ({ hold }: (typeof ready)[number]) => hold),
      Order.mapInput(Order.Number, ({ score }: (typeof ready)[number]) => score),
    );
    Array.forEach(Array.drop(ready, 1), (next, at) => {
      expect(order(Option.getOrThrow(Array.get(ready, at)), next)).toBeLessThanOrEqual(0);
    });
  },
);

it.prop("landing is the same whatever order the stacks come in", [Generated], ([generated]) => {
  const tasks = tasksOf(generated);
  const live = liveOf(generated);
  expect(schedule(Array.reverse(tasks), live).landing).toStrictEqual(schedule(tasks, live).landing);
});
