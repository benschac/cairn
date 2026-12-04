import { Event, EventStatus, Manifest, TaskId, emptyBackfill } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, HashSet, Option, Result, Schema, String } from "effect";

import { briefTasksOf } from "../src/brief.ts";
import { GitCommit } from "../src/derive.ts";
import { indexOf } from "../src/relation-index.ts";
import { rollupOf } from "../src/rollup.ts";
import { TaskIdOrder } from "../src/task-order.ts";
import { traceOf } from "../src/trace.ts";

const PRD = Array.join(
  [
    "# Product {#prd.product}",
    "",
    "## Viewer {#prd.viewer}",
    "",
    "Done when:",
    "",
    "- It shows. {#prd.viewer#v1}",
    "",
  ],
  "\n",
);
const SPEC = Array.join(
  ["# Spec {#spec.root}", "", "## Server {#spec.server}", "", "- Implements: `prd.viewer`", ""],
  "\n",
);

const COUNT = 8;
const Pointer = Schema.Int.check(Schema.isBetween({ maximum: COUNT - 1, minimum: 0 }));

/**
 * Tasks in a forest: each is a root or built on an earlier task, which keeps parents from closing
 * a cycle. They need any others, themselves included, so some close a cycle of needs. A task is
 * pending, running, done or landed.
 */
const Plan = Schema.Array(
  Schema.Struct({
    needs: Schema.Array(Pointer).check(Schema.isMaxLength(3)),
    parent: Schema.Int.check(Schema.isBetween({ maximum: COUNT, minimum: 0 })),
    progress: Schema.Literals([0, 1, 2, 3]),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(COUNT));
type Plan = typeof Plan.Type;

/** IDs named on the command line: a task of the plan, or one past its end, which no manifest has. */
const Named = Schema.Array(
  Schema.Int.check(Schema.isBetween({ maximum: COUNT + 1, minimum: 0 })),
).check(Schema.isMaxLength(5));

const idAt = (at: number) => TaskId.make(`t${at + 1}`);

const parentOf = (plan: Plan, at: number): number | null =>
  Option.match(Array.get(plan, at), {
    onNone: () => null,
    onSome: ({ parent }) => (parent >= 1 && parent <= at ? parent - 1 : null),
  });

const manifestOf = (plan: Plan): Manifest =>
  Schema.decodeUnknownSync(Manifest)({
    baseBranch: "main",
    feature: "product",
    tasks: Array.map(plan, ({ needs }, at) => ({
      branch: `product/0${at + 1}-task`,
      commits: [],
      dependsOn: Array.dedupe(
        Array.map(
          Array.filter(needs, (need) => need < Array.length(plan)),
          idAt,
        ),
      ),
      files: [],
      humanGate: { reasons: [], required: false },
      id: idAt(at),
      model: "sonnet",
      parent: Option.getOrNull(Option.map(Option.fromNullOr(parentOf(plan, at)), idAt)),
      prdSections: ["prd.viewer"],
      reasoning: "low",
      sessions: [],
      specSections: ["spec.server"],
      status: "pending",
      title: `Task ${at + 1}`,
      worktree: null,
    })),
    version: 1,
  });

// The last step lands: its events end at done and a commit on the base branch carries its trailer.
const PROGRESS: ReadonlyArray<ReadonlyArray<EventStatus>> = [
  [],
  ["running"],
  ["running", "done"],
  ["running", "done"],
];

const eventsOf = (plan: Plan): ReadonlyArray<Event> =>
  Array.flatMap(plan, ({ progress }, at) =>
    Array.map(
      Option.getOrElse(Array.get(PROGRESS, progress), () => []),
      (status, step) =>
        Schema.decodeSync(Event)({
          status,
          taskId: idAt(at),
          ts: DateTime.formatIso(DateTime.makeUnsafe((10 * at + step) * 1000)),
        }),
    ),
  );

/** A commit with the task's trailer that the base branch reaches, which is what lands it. */
const landedCommitOf = (taskId: TaskId, at: number): GitCommit =>
  Schema.decodeSync(GitCommit)({
    branch: null,
    files: [],
    onBase: true,
    parents: [],
    sections: ["spec.server"],
    session: null,
    sha: String.padStart(40, "0")(`${at + 1}`),
    subject: `Land ${taskId}`,
    taskId,
  });

const traceFor = (plan: Plan) =>
  traceOf({
    backfill: emptyBackfill,
    commits: Array.filterMap(Array.range(0, Array.length(plan) - 1), (at) =>
      isLanded(plan, at) ? Result.succeed(landedCommitOf(idAt(at), at)) : Result.failVoid,
    ),
    config: { humanPaths: [] },
    events: eventsOf(plan),
    judgments: [],
    manifest: manifestOf(plan),
    notes: [],
    prd: PRD,
    rollup: rollupOf,
    spec: SPEC,
    specIndex: [],
  });

const isLanded = (plan: Plan, at: number) =>
  Option.exists(Array.get(plan, at), ({ progress }) => progress === 3);

/** The task and every task built on it through parents, found by walking up from each task. */
const builtOn = (plan: Plan, root: number): ReadonlyArray<number> =>
  Array.filter(Array.range(0, Array.length(plan) - 1), (at) => {
    const climb = (from: number): boolean =>
      from === root ||
      Option.match(Option.fromNullOr(parentOf(plan, from)), {
        onNone: () => false,
        onSome: (parent) => climb(parent),
      });
    return climb(at);
  });

/** The tasks buildOrder leaves out: those in a cycle of needs, which prd lint rejects as need-cycle. */
const cyclicOf = (trace: ReturnType<typeof traceFor>) =>
  HashSet.fromIterable(Array.flatten(indexOf({ trace }).cycles));

const idsOf = (pointers: ReadonlyArray<number>) => Array.map(pointers, idAt);
const sameIds = (a: ReadonlyArray<TaskId>, b: ReadonlyArray<TaskId>) =>
  expect(Array.sort(a, TaskIdOrder)).toEqual(Array.sort(b, TaskIdOrder));

it.prop(
  "briefTasksOf never returns a landed task, and never an ID that was not named but for the stack of a single named root; every unknown ID is returned and nothing else is (spec.cli.prd-brief#t1)",
  [Plan, Named],
  ([plan, named]) => {
    const trace = traceFor(plan);
    const ids = idsOf(named);
    const chosen = briefTasksOf(trace, indexOf({ trace }), ids);
    const cyclic = cyclicOf(trace);
    const known = Array.map(trace.tasks, ({ id }) => id);
    const landed = Array.map(
      Array.filter(trace.tasks, ({ status }) => status === "landed"),
      ({ id }) => id,
    );
    Array.forEach(landed, (id) => expect(chosen.tasks).not.toContain(id));
    expect(Array.dedupe(chosen.tasks)).toEqual(chosen.tasks);
    expect(chosen.unknown).toEqual(
      Array.dedupe(Array.filter(ids, (id) => !Array.contains(known, id))),
    );
    Array.forEach(chosen.tasks, (id) => expect(known).toContain(id));
    const single = Array.dedupe(ids);
    const stackCase =
      Array.length(single) === 1 &&
      Array.some(trace.tasks, (task) => task.id === single[0] && task.parent === null);
    if (!stackCase) {
      sameIds(
        chosen.tasks,
        Array.filter(
          single,
          (id) =>
            Array.contains(known, id) && !Array.contains(landed, id) && !HashSet.has(cyclic, id),
        ),
      );
    }
  },
);

it.prop(
  "for a single root, briefTasksOf returns exactly the unlanded tasks of that stack (spec.cli.prd-brief#t2)",
  [Plan],
  ([plan]) => {
    const trace = traceFor(plan);
    const index = indexOf({ trace });
    const cyclic = cyclicOf(trace);
    Array.forEach(
      Array.filter(Array.range(0, Array.length(plan) - 1), (at) => parentOf(plan, at) === null),
      (root) => {
        const chosen = briefTasksOf(trace, index, [idAt(root)]);
        sameIds(
          chosen.tasks,
          idsOf(
            Array.filter(
              builtOn(plan, root),
              (at) => !isLanded(plan, at) && !HashSet.has(cyclic, idAt(at)),
            ),
          ),
        );
        expect(chosen.unknown).toEqual([]);
      },
    );
  },
);

it.prop(
  "a single ID of a task built on another, or several IDs, name exactly those tasks, whatever is built on them (spec.cli.prd-brief#t2)",
  [Plan],
  ([plan]) => {
    const trace = traceFor(plan);
    const index = indexOf({ trace });
    const cyclic = cyclicOf(trace);
    const selectable = (at: number) => !isLanded(plan, at) && !HashSet.has(cyclic, idAt(at));
    const inner = Array.filter(
      Array.range(0, Array.length(plan) - 1),
      (at) => parentOf(plan, at) !== null,
    );
    Array.forEach(inner, (at) =>
      sameIds(briefTasksOf(trace, index, [idAt(at)]).tasks, selectable(at) ? [idAt(at)] : []),
    );
    const everyRoot = Array.filter(
      Array.range(0, Array.length(plan) - 1),
      (at) => parentOf(plan, at) === null,
    );
    // One root alone names its stack, so the roots named together need to be at least two.
    if (Array.length(everyRoot) >= 2) {
      sameIds(
        briefTasksOf(trace, index, idsOf(everyRoot)).tasks,
        idsOf(Array.filter(everyRoot, selectable)),
      );
    }
  },
);

it.prop(
  "in briefTasksOf's order every task comes after each selected task it needs, and a task in a cycle of needs is left out, as buildOrder leaves it (spec.cli.prd-brief#t3)",
  [Plan],
  ([plan]) => {
    const trace = traceFor(plan);
    const index = indexOf({ trace });
    const { tasks } = briefTasksOf(
      trace,
      index,
      Array.map(trace.tasks, ({ id }) => id),
    );
    const cyclic = HashSet.fromIterable(Array.flatten(index.cycles));
    const at = (id: TaskId) => Array.findFirstIndex(tasks, (other) => other === id);
    Array.forEach(trace.tasks, (task) =>
      Array.forEach(task.dependsOn, (need) => {
        if (HashSet.has(cyclic, need) || HashSet.has(cyclic, task.id)) return;
        if (Option.isNone(at(need)) || Option.isNone(at(task.id))) return;
        expect(Option.getOrThrow(at(need))).toBeLessThan(Option.getOrThrow(at(task.id)));
      }),
    );
    // The order is buildOrder's, so a task in a cycle is not in it, and nothing is put after a
    // task that needs it.
    Array.forEach(tasks, (id) => expect(HashSet.has(cyclic, id)).toBe(false));
    expect(tasks).toEqual(
      index.buildOrder(
        Array.map(
          Array.filter(trace.tasks, ({ status }) => status !== "landed"),
          ({ id }) => id,
        ),
      ),
    );
  },
);

it.prop(
  "with no needs between them, briefTasksOf puts the tasks in id order however they were named (spec.cli.prd-brief#t3)",
  [Plan, Named],
  ([plan, named]) => {
    const free = Array.map(plan, ({ parent, progress }) => ({ needs: [], parent, progress }));
    const trace = traceFor(free);
    const chosen = briefTasksOf(trace, indexOf({ trace }), idsOf(named));
    expect(chosen.tasks).toEqual(Array.sort(chosen.tasks, TaskIdOrder));
  },
);

it("a task in a cycle of needs is left out, so it is never put after a task that needs it", () => {
  const plan: Plan = [
    { needs: [1], parent: 0, progress: 0 },
    { needs: [0], parent: 0, progress: 0 },
    { needs: [], parent: 0, progress: 0 },
    { needs: [0], parent: 0, progress: 0 },
  ];
  const trace = traceFor(plan);
  expect(briefTasksOf(trace, indexOf({ trace }), [idAt(0), idAt(1), idAt(2), idAt(3)])).toEqual({
    tasks: [idAt(2), idAt(3)],
    unknown: [],
  });
});

it("the same ID named twice is one ID, so a root named twice means itself, not its stack", () => {
  const plan: Plan = [
    { needs: [], parent: 0, progress: 0 },
    { needs: [], parent: 1, progress: 0 },
  ];
  const trace = traceFor(plan);
  const index = indexOf({ trace });
  expect(briefTasksOf(trace, index, [idAt(0)]).tasks).toEqual([idAt(0), idAt(1)]);
  expect(briefTasksOf(trace, index, [idAt(0), idAt(0)]).tasks).toEqual([idAt(0)]);
});

it("naming a landed root gives the unlanded tasks built on it; naming two built-on tasks and an unknown ID gives the two, in build order, with the unknown ID apart", () => {
  const plan: Plan = [
    { needs: [], parent: 0, progress: 3 },
    { needs: [0], parent: 1, progress: 1 },
    { needs: [1], parent: 2, progress: 0 },
    { needs: [], parent: 0, progress: 0 },
  ];
  const trace = traceFor(plan);
  const index = indexOf({ trace });
  expect(briefTasksOf(trace, index, [idAt(0)])).toEqual({
    tasks: [idAt(1), idAt(2)],
    unknown: [],
  });
  expect(briefTasksOf(trace, index, [idAt(2), idAt(1), TaskId.make("t99"), idAt(2)])).toEqual({
    tasks: [idAt(1), idAt(2)],
    unknown: [TaskId.make("t99")],
  });
  expect(briefTasksOf(trace, index, [TaskId.make("t99")])).toEqual({
    tasks: [],
    unknown: [TaskId.make("t99")],
  });
});
