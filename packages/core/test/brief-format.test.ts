import {
  Event,
  EventStatus,
  Manifest,
  SessionId,
  TaskId,
  emptyBackfill,
  parseTrailers,
} from "@prddd/contract";
import type { TaskStatus } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Option, Order, Record, Result, Schema, String } from "effect";

import { briefDataOf, briefMarkdownOf, briefOf, specRangesOf } from "../src/brief-format.ts";
import { GitCommit } from "../src/derive.ts";
import { rollupOf } from "../src/rollup.ts";
import { TaskIdOrder } from "../src/task-order.ts";
import { traceOf } from "../src/trace.ts";

const prdOf = (statements: ReadonlyArray<string>) =>
  Array.join(
    Array.flatten([
      ["# Product {#prd.product}", "", "## Viewer {#prd.viewer}", "", "Done when:", ""],
      Array.map(statements, (text, at) => `- ${text} {#prd.viewer#v${at + 1}}`),
      [""],
    ]),
    "\n",
  );
const SPEC = Array.join(
  [
    "# Spec {#spec.root}", // 1
    "", // 2
    "## Server {#spec.server}", // 3
    "", // 4
    "- Implements: `prd.viewer`", // 5
    "", // 6
    "### Routes {#spec.server.routes}", // 7
    "", // 8
    "Text.", // 9
    "", // 10
    "### Plain heading", // 11
    "", // 12
    "## Last {#spec.last}", // 13
    "", // 14
    "- Implements: `prd.viewer`", // 15
  ],
  "\n",
);
const SPEC_LINES = 15;

interface Shape {
  readonly branch?: string;
  readonly dependsOn?: ReadonlyArray<string>;
  readonly files?: ReadonlyArray<string>;
  readonly parent?: string | null;
  readonly progress?: ReadonlyArray<TaskStatus>;
  readonly specSections?: ReadonlyArray<string>;
}

const traceOfShapes = (
  shapes: Record.ReadonlyRecord<string, Shape>,
  statements: ReadonlyArray<string>,
  spec: string = SPEC,
) => {
  const ids = Record.keys(shapes);
  const progressOf = (id: string): ReadonlyArray<TaskStatus> =>
    Option.getOrElse(
      Option.flatMapNullishOr(Record.get(shapes, id), ({ progress }) => progress),
      () => [],
    );
  return traceOf({
    backfill: emptyBackfill,
    // A task lands through a commit with its trailer that the base branch reaches, never an event.
    commits: Array.filterMap(ids, (id, at) =>
      Array.contains(progressOf(id), "landed")
        ? Result.succeed(
            Schema.decodeSync(GitCommit)({
              branch: null,
              files: [],
              onBase: true,
              parents: [],
              sections: ["spec.server"],
              session: null,
              sha: String.padStart(40, "0")(`${at + 1}`),
              subject: `Land ${id}`,
              taskId: id,
            }),
          )
        : Result.failVoid,
    ),
    config: { humanPaths: [] },
    events: Array.flatMap(ids, (id, at) =>
      Array.map(Array.filter(progressOf(id), Schema.is(EventStatus)), (status, step) =>
        Schema.decodeSync(Event)({
          status,
          taskId: TaskId.make(id),
          ts: DateTime.formatIso(DateTime.makeUnsafe((10 * at + step) * 1000)),
        }),
      ),
    ),
    judgments: [],
    manifest: Schema.decodeUnknownSync(Manifest)({
      baseBranch: "main",
      feature: "product",
      tasks: Array.map(ids, (id, at) => {
        const shape = Option.getOrElse(Record.get(shapes, id), (): Shape => ({}));
        return {
          branch: shape.branch ?? `product/0${at + 1}-task`,
          commits: [],
          dependsOn: shape.dependsOn ?? [],
          files: shape.files ?? [],
          humanGate: { reasons: [], required: false },
          id,
          model: "sonnet",
          parent: shape.parent ?? null,
          prdSections: ["prd.viewer"],
          reasoning: "medium",
          sessions: [],
          specSections: shape.specSections ?? ["spec.server"],
          status: "pending",
          title: `Task ${id}`,
          worktree: null,
        };
      }),
      version: 1,
    }),
    notes: [],
    prd: prdOf(statements),
    rollup: rollupOf,
    spec,
    specIndex: [],
  });
};

const ids = (...names: ReadonlyArray<string>) => Array.map(names, (name) => TaskId.make(name));

const EXAMPLE = traceOfShapes(
  {
    t1: {},
    t2: {
      dependsOn: ["t3"],
      files: ["a.ts", "b.ts"],
      parent: "t1",
      specSections: ["spec.server", "spec.last"],
    },
    t3: {},
  },
  ["It shows.", "Draft: It scrolls."],
);
const BASE = "http://localhost:4310";

it("a brief is one part per task in the spec's layout, with a draft marked, the branch on its parent, the tasks it waits for, line ranges and trailers without a session (spec.cli.prd-brief#t4)", () => {
  expect(
    briefOf(EXAMPLE, ids("t1", "t2"), { base: BASE, specLines: SPEC_LINES, steps: null }),
  ).toBe(
    Array.join(
      [
        "## t1 · Task t1",
        "",
        "- Branch: product/01-task, on main",
        "- Model: sonnet, medium reasoning",
        "- Viewer: http://localhost:4310/task/t1",
        "",
        "Done when:",
        "- It shows.",
        "- DRAFT, nobody has agreed to this: It scrolls.",
        "",
        "Spec sections:",
        "- spec.server · .cairn/spec.md lines 3–6",
        "",
        "Files the plan expects: none.",
        "",
        "End every commit with:",
        "Cairn-Task: t1",
        "Cairn-Section: spec.server",
        "",
        "## t2 · Task t2",
        "",
        "- Branch: product/02-task, on product/01-task once t3 has landed",
        "- Model: sonnet, medium reasoning",
        "- Viewer: http://localhost:4310/task/t2",
        "",
        "Done when:",
        "- It shows.",
        "- DRAFT, nobody has agreed to this: It scrolls.",
        "",
        "Spec sections:",
        "- spec.server · .cairn/spec.md lines 3–6",
        "- spec.last · .cairn/spec.md lines 13–15",
        "",
        "Files the plan expects:",
        "- a.ts",
        "- b.ts",
        "",
        "End every commit with:",
        "Cairn-Task: t2",
        "Cairn-Section: spec.server",
        "Cairn-Section: spec.last",
      ],
      "\n",
    ),
  );
});

it("a draft statement is marked as a draft in the data and the markdown, and a confirmed one is not (spec.cli.prd-brief#t4)", () => {
  const [task] = briefDataOf(EXAMPLE, ids("t1"), { base: BASE, specLines: SPEC_LINES });
  expect(task?.doneWhen).toBe(
    "Done when:\n- It shows.\n- DRAFT, nobody has agreed to this: It scrolls.",
  );
});

it("a task no statement names says so instead of listing none", () => {
  const trace = traceOfShapes({ t1: {} }, []);
  expect(briefOf(trace, ids("t1"), { base: "", specLines: SPEC_LINES, steps: null })).toContain(
    "\n\nDone when: no statement names this task.\n\n",
  );
});

it("an empty base prints the viewer path alone, and a section the spec has no heading for has no range", () => {
  const trace = traceOfShapes({ t1: { specSections: ["spec.missing"] } }, ["It shows."]);
  const [task] = briefDataOf(trace, ids("t1"), { base: "", specLines: SPEC_LINES });
  expect(task?.viewer).toBe("/task/t1");
  expect(task?.specSections).toEqual([{ id: "spec.missing", path: ".cairn/spec.md", range: null }]);
  expect(briefOf(trace, ids("t1"), { base: "", specLines: SPEC_LINES, steps: null })).toContain(
    "\nSpec sections:\n- spec.missing\n",
  );
});

it("a task already landed on another stack, and one on its own stack, are not waited for; three that are get named in a list", () => {
  const trace = traceOfShapes(
    {
      t1: { progress: ["running", "done", "landed"] },
      t2: { dependsOn: ["t1", "t5"], parent: "t5" },
      t3: {},
      t4: {},
      t5: {},
      t6: { dependsOn: ["t4", "t3", "t1"] },
    },
    ["It shows."],
  );
  const data = briefDataOf(trace, ids("t2", "t6"), { base: "", specLines: SPEC_LINES });
  expect(Array.map(data, ({ waitsFor }) => waitsFor)).toEqual([[], ["t3", "t4"]]);
  const plan = briefOf(trace, ids("t6"), { base: "", specLines: SPEC_LINES, steps: null });
  expect(plan).toContain("on main once t3 and t4 have landed\n");
  const three = traceOfShapes({ t1: {}, t2: {}, t3: {}, t4: { dependsOn: ["t1", "t2", "t3"] } }, [
    "It shows.",
  ]);
  expect(briefOf(three, ids("t4"), { base: "", specLines: SPEC_LINES, steps: null })).toContain(
    "on main once t1, t2 and t3 have landed\n",
  );
});

it("a spec with CRLF line endings has the same ranges as with LF, and the brief names them", () => {
  const crlf = Array.join(String.split(SPEC, "\n"), "\r\n");
  const lf = specRangesOf(SPEC, SPEC_LINES);
  expect(Record.size(lf)).toBeGreaterThan(0);
  expect(specRangesOf(crlf, SPEC_LINES)).toEqual(lf);
  const trace = traceOfShapes({ t3: {} }, ["It shows."], crlf);
  expect(briefOf(trace, ids("t3"), { base: "", specLines: SPEC_LINES, steps: null })).toContain(
    "- spec.server · .cairn/spec.md lines 3–6\n",
  );
});

it("a long chain of parents does not overflow the stack, and tasks on a chain are one stack", () => {
  const size = 2000;
  const template = Option.getOrThrow(Array.head(EXAMPLE.tasks));
  const taskAt = (
    at: number,
    shape: { dependsOn?: ReadonlyArray<string>; parent: string | null },
  ) => ({
    ...template,
    branch: `product/${at}-task`,
    dependsOn: Array.map(shape.dependsOn ?? [], (need) => TaskId.make(need)),
    id: TaskId.make(`t${at}`),
    parent: Option.getOrNull(
      Option.map(Option.fromNullOr(shape.parent), (parent) => TaskId.make(parent)),
    ),
  });
  // traceOf's own index recurses once per task, so a trace this long is put together by hand.
  const trace = {
    ...EXAMPLE,
    tasks: Array.flatten([
      Array.makeBy(size, (at) => taskAt(at + 1, { parent: at === 0 ? null : `t${at}` })),
      [
        taskAt(size + 1, { parent: null }),
        taskAt(size + 2, { dependsOn: [`t${size + 1}`, `t${size}`], parent: null }),
      ],
    ]),
  };
  const data = briefDataOf(trace, ids("t1000", "t2000", "t2002"), {
    base: "",
    specLines: SPEC_LINES,
  });
  expect(Array.map(data, ({ onBranch }) => onBranch)).toEqual([
    "product/999-task",
    "product/1999-task",
    "main",
  ]);
  expect(Array.map(data, ({ waitsFor }) => waitsFor)).toEqual([[], [], ["t2000", "t2001"]]);
});

it("tasks whose parents form a cycle are one stack, so a need among them is not waited for", () => {
  const trace = traceOfShapes(
    { t1: { dependsOn: ["t2"], parent: "t2" }, t2: { parent: "t1" }, t3: { dependsOn: ["t1"] } },
    ["It shows."],
  );
  const data = briefDataOf(trace, ids("t1", "t3"), { base: "", specLines: SPEC_LINES });
  expect(Array.map(data, ({ waitsFor }) => waitsFor)).toEqual([[], ["t1"]]);
});

it("a task the trace does not have is left out of the brief", () => {
  expect(
    briefOf(EXAMPLE, ids("t99", "t3"), { base: "", specLines: SPEC_LINES, steps: null }),
  ).toMatch(/^## t3 · Task t3\n/u);
});

it.prop(
  "with steps, the brief is the plan's part, a blank line, a --- line, a blank line and the steps byte for byte, whatever they hold (spec.cli.prd-brief#t4)",
  [Schema.String],
  ([steps]) => {
    const options = { base: BASE, specLines: SPEC_LINES };
    const plan = briefOf(EXAMPLE, ids("t1", "t2"), { ...options, steps: null });
    const withSteps = briefOf(EXAMPLE, ids("t1", "t2"), { ...options, steps });
    expect(withSteps).toBe(`${plan}\n\n---\n\n${steps}`);
    expect(String.endsWith(steps)(withSteps)).toBe(true);
    expect(Array.contains(String.split(plan, "\n"), "---")).toBe(false);
  },
);

it.prop(
  "briefMarkdownOf prints the data briefDataOf already gave, as briefOf does, whatever the steps hold",
  [Schema.NullOr(Schema.String)],
  ([steps]) => {
    const options = { base: BASE, specLines: SPEC_LINES };
    const data = briefDataOf(EXAMPLE, ids("t1", "t2"), options);
    expect(briefMarkdownOf(data, steps)).toBe(
      briefOf(EXAMPLE, ids("t1", "t2"), { ...options, steps }),
    );
  },
);

const Heading = Schema.Struct({
  body: Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 0 })),
  fenced: Schema.Boolean,
  level: Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 1 })),
  withId: Schema.Boolean,
});

it.prop(
  "every spec range starts on its section's heading line, ends at or before the file's last line and does not reach the next heading of any level (spec.cli.prd-brief#t5)",
  [Schema.Array(Heading).check(Schema.isMinLength(1), Schema.isMaxLength(8))],
  ([headings]) => {
    const built = Array.reduce(
      headings,
      { headingLines: [] as ReadonlyArray<number>, lines: [] as ReadonlyArray<string> },
      (state, heading, at) => {
        const title = `${String.repeat(heading.level)("#")} Title ${at}${heading.withId ? ` {#spec.s${at}}` : ""}`;
        const body = Array.makeBy(heading.body, (n) => `Line ${n}.`);
        const fence = heading.fenced ? ["```", "# not a heading", "```"] : [];
        return {
          headingLines: Array.append(state.headingLines, Array.length(state.lines) + 1),
          lines: Array.appendAll(Array.append(state.lines, title), Array.appendAll(body, fence)),
        };
      },
    );
    const specLines = Array.length(built.lines);
    const ranges = specRangesOf(Array.join(built.lines, "\n"), specLines);
    expect(Record.size(ranges)).toBe(Array.length(Array.filter(headings, ({ withId }) => withId)));
    Array.forEach(headings, ({ withId }, at) => {
      if (!withId) return;
      const range = Option.getOrThrow(Record.get(ranges, `spec.s${at}`));
      const start = Option.getOrThrow(Array.get(built.headingLines, at));
      const next = Option.getOrElse(Array.get(built.headingLines, at + 1), () => specLines + 1);
      expect(range.start).toBe(start);
      expect(range.end).toBeLessThanOrEqual(specLines);
      expect(range.end).toBeGreaterThanOrEqual(range.start);
      expect(range.end).toBeLessThan(next);
      expect(range.end).toBe(next - 1);
    });
  },
);

const Plan = Schema.Array(
  Schema.Struct({
    needs: Schema.Array(Schema.Int.check(Schema.isBetween({ maximum: 7, minimum: 0 }))).check(
      Schema.isMaxLength(3),
    ),
    parent: Schema.Int.check(Schema.isBetween({ maximum: 8, minimum: 0 })),
    progress: Schema.Literals([0, 1, 2, 3]),
    sections: Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 1 })),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(8));
type Plan = typeof Plan.Type;

const nameAt = (at: number) => `t${at + 1}`;
const SECTIONS = ["spec.server", "spec.server.routes", "spec.last"];
const PROGRESS: ReadonlyArray<ReadonlyArray<TaskStatus>> = [
  [],
  ["running"],
  ["running", "done"],
  ["running", "done", "landed"],
];
const parentOf = (plan: Plan, at: number): number | null =>
  Option.match(Array.get(plan, at), {
    onNone: () => null,
    onSome: ({ parent }) => (parent >= 1 && parent <= at ? parent - 1 : null),
  });
const rootOf = (plan: Plan, at: number): number =>
  Option.match(Option.fromNullOr(parentOf(plan, at)), {
    onNone: () => at,
    onSome: (parent) => rootOf(plan, parent),
  });
const shapesOf = (plan: Plan) =>
  Record.fromEntries(
    Array.map(plan, (task, at): readonly [string, Shape] => [
      nameAt(at),
      {
        dependsOn: Array.dedupe(
          Array.map(
            Array.filter(task.needs, (need) => need < Array.length(plan)),
            nameAt,
          ),
        ),
        parent: Option.getOrNull(Option.map(Option.fromNullOr(parentOf(plan, at)), nameAt)),
        progress: Option.getOrElse(Array.get(PROGRESS, task.progress), () => []),
        specSections: Array.take(SECTIONS, task.sections),
      },
    ]),
  );

it.prop(
  "for any plan each task waits only for unlanded tasks it needs on other stacks, is on its parent's branch or the base, and ends with trailers the commit-msg hook reads (spec.cli.prd-brief#t4)",
  [Plan],
  ([plan]) => {
    const trace = traceOfShapes(shapesOf(plan), ["It shows."]);
    const named = Array.reverse(Array.map(trace.tasks, ({ id }) => id));
    const data = briefDataOf(trace, named, { base: BASE, specLines: SPEC_LINES });
    expect(Array.map(data, ({ id }) => id)).toEqual(named);
    Array.forEach(data, (task) => {
      const at = Option.getOrThrow(Array.findFirstIndex(trace.tasks, ({ id }) => id === task.id));
      const manifestTask = Option.getOrThrow(Array.get(trace.tasks, at));
      const position = (id: TaskId) =>
        Option.getOrThrow(Array.findFirstIndex(trace.tasks, (other) => other.id === id));
      const expectedWaits = Array.sort(
        Array.filter(
          Array.dedupe(manifestTask.dependsOn),
          (need) =>
            rootOf(plan, position(need)) !== rootOf(plan, at) &&
            !Option.exists(Array.get(plan, position(need)), ({ progress }) => progress === 3),
        ),
        TaskIdOrder,
      );
      expect(task.waitsFor).toEqual(expectedWaits);
      expect(task.onBranch).toBe(
        Option.match(Option.fromNullOr(parentOf(plan, at)), {
          onNone: () => "main",
          onSome: (parent) => `product/0${parent + 1}-task`,
        }),
      );
      const message = `Do it\n\nBody.\n\n${Array.join(task.trailers, "\n")}\nCairn-Session: s_abcdef\n`;
      const parsed = parseTrailers(message);
      expect(Result.isSuccess(parsed)).toBe(true);
      expect(Result.getOrThrow(parsed)).toEqual({
        sections: manifestTask.specSections,
        sessionId: SessionId.make("s_abcdef"),
        taskId: task.id,
      });
      expect(Array.some(task.trailers, String.startsWith("Cairn-Session"))).toBe(false);
    });
    const markdown = briefOf(trace, named, { base: BASE, specLines: SPEC_LINES, steps: null });
    const places = Array.map(named, (id) =>
      Option.getOrThrow(String.indexOf(`## ${id} · `)(markdown)),
    );
    expect(places).toEqual(Array.sort(places, Order.Number));
  },
);
