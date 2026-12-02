import { LinkFromPath, SessionId, formatStatements, formatTrailers } from "@prddd/contract";
import type { SpecSectionId, TaskId, Trace, TraceTask } from "@prddd/contract";
import { Array, Number, Option, Order, Record, Schema, String, pipe } from "effect";

import { sectionsOf } from "./sections.ts";
import { TaskIdOrder, stacksOf } from "./stacks.ts";

/** The 1-based lines of a spec section in `spec.md`, both included. */
export interface BriefRange {
  readonly end: number;
  readonly start: number;
}

/** A spec section a task builds, and where to read it. */
export interface BriefSpecSection {
  readonly id: SpecSectionId;
  /** The spec's path in the repo, from the trace. */
  readonly path: string;
  /** `null` when `spec.md` has no heading with this ID. */
  readonly range: BriefRange | null;
}

/**
 * What a brief says about one task: each field of its part (see `spec.cli.prd-brief`). `prd brief
 * --json` prints these, and `formatBriefTask` writes the same fields as markdown.
 */
export interface BriefTask {
  /** The task's branch. */
  readonly branch: string;
  /** The text under `Done when`: the statements, or the sentence that none names this task. */
  readonly doneWhen: string;
  readonly files: ReadonlyArray<string>;
  readonly id: TaskId;
  readonly model: string;
  /** The parent task's branch, or the base branch for a task with no parent. */
  readonly onBranch: string;
  readonly reasoning: string;
  readonly specSections: ReadonlyArray<BriefSpecSection>;
  readonly title: string;
  /** `Cairn-Task` and one `Cairn-Section` per spec section: the lines to end every commit with. */
  readonly trailers: ReadonlyArray<string>;
  /** `base` and the link path of the task. */
  readonly viewer: string;
  /** Tasks on other stacks that this one needs and that have not landed, in `TaskIdOrder`. */
  readonly waitsFor: ReadonlyArray<TaskId>;
}

/** What `briefOf` reads besides the trace. */
export interface BriefOptions {
  /** What goes before the viewer path: `http://localhost:4310`, or `""` for the path alone. */
  readonly base: string;
  /** The number of lines in `spec.md`. */
  readonly specLines: number;
  /** The text of `.cairn/brief.md`, or `null` when there is none. */
  readonly steps: string | null;
}

/**
 * The line range of every spec section with an ID in `markdown`, by ID. A range starts at the
 * section's heading and ends on the line before the next heading of any level, or at line
 * `specLines` for the last heading, so a parent's range does not repeat its children's. Headings in
 * a code fence are not headings, as `sectionsOf` reads them.
 */
export const specRangesOf = (
  markdown: string,
  specLines: number,
): Record.ReadonlyRecord<string, BriefRange> => {
  const sections = sectionsOf(markdown);
  const headings = Array.sort(
    Array.map(sections, ({ line }) => line),
    Order.Number,
  );
  return Record.fromEntries(
    Array.getSomes(
      Array.map(sections, (section) =>
        Option.map(Option.fromUndefinedOr(section.id), (id): readonly [string, BriefRange] => [
          id,
          {
            end: Option.match(
              Array.findFirst(headings, (line) => line > section.line),
              {
                onNone: () => Number.max(section.line, specLines),
                onSome: (next) => next - 1,
              },
            ),
            start: section.line,
          },
        ]),
      ),
    ),
  );
};

/** The trailers' own lines, without `Cairn-Session`: the orchestrator adds it. */
const trailerLinesOf = (task: Pick<TraceTask, "id" | "specSections">): ReadonlyArray<string> =>
  Array.filter(
    String.split(
      formatTrailers({
        sections: task.specSections,
        // formatTrailers always writes a session; its line is dropped below.
        sessionId: SessionId.make("s_000000"),
        taskId: task.id,
      }),
      "\n",
    ),
    (line) => !String.startsWith("Cairn-Session:")(line),
  );

const NO_STATEMENT = "Done when: no statement names this task.";

/**
 * The part of the brief for each of `ids`, in that order: an ID the trace does not have is
 * skipped. `ids` comes from `briefTasksOf`.
 *
 * A task's `onBranch` is its parent's branch, or the trace's base branch. `waitsFor` names the
 * tasks it needs on other stacks that have not landed; a task it needs on its own stack is built
 * under it, so it is not waited for.
 */
export const briefDataOf = (
  trace: Pick<Trace, "baseBranch" | "prd" | "spec" | "tasks">,
  ids: ReadonlyArray<TaskId>,
  options: Pick<BriefOptions, "base" | "specLines">,
): ReadonlyArray<BriefTask> => {
  const ranges = specRangesOf(trace.spec.markdown, options.specLines);
  const stacks = stacksOf(trace.tasks);
  const byId = Record.fromIterableWith(trace.tasks, (task) => [task.id, task]);
  const sameStack = (a: TaskId, b: TaskId) =>
    Array.some(stacks, ({ cells }) => Record.has(cells, a) && Record.has(cells, b));
  return Array.getSomes(
    Array.map(ids, (id) =>
      Option.map(Record.get(byId, id), (task): BriefTask => {
        const doneWhen = formatStatements(task, trace, { order: "document" });
        return {
          branch: task.branch,
          doneWhen: String.isEmpty(doneWhen) ? NO_STATEMENT : doneWhen,
          files: task.files,
          id: task.id,
          model: task.model,
          onBranch: pipe(
            Option.fromNullOr(task.parent),
            Option.flatMap((parent) => Record.get(byId, parent)),
            Option.match({ onNone: () => trace.baseBranch, onSome: ({ branch }) => branch }),
          ),
          reasoning: task.reasoning,
          specSections: Array.map(task.specSections, (section) => ({
            id: section,
            path: trace.spec.path,
            range: Option.getOrNull(Record.get(ranges, section)),
          })),
          title: task.title,
          trailers: trailerLinesOf(task),
          viewer: `${options.base}${Schema.encodeSync(LinkFromPath)([{ id: task.id, kind: "task" }])}`,
          waitsFor: Array.sort(
            Array.filter(
              Array.dedupe(task.dependsOn),
              (need) =>
                !sameStack(task.id, need) &&
                Option.exists(Record.get(byId, need), ({ status }) => status !== "landed"),
            ),
            TaskIdOrder,
          ),
        };
      }),
    ),
  );
};

/** `t1`, `t1 and t2`, `t1, t2 and t3`. */
const listOf = (ids: ReadonlyArray<string>): string =>
  Array.matchRight(ids, {
    onEmpty: () => "",
    onNonEmpty: (init, last) =>
      Array.isReadonlyArrayEmpty(init) ? last : `${Array.join(init, ", ")} and ${last}`,
  });

const bullets = (lines: ReadonlyArray<string>): string =>
  Array.join(
    Array.map(lines, (line) => `- ${line}`),
    "\n",
  );

/** One task's part of the brief, as the spec lays it out. */
export const formatBriefTask = (task: BriefTask): string => {
  const waits = Array.isReadonlyArrayEmpty(task.waitsFor)
    ? ""
    : ` once ${listOf(task.waitsFor)} ${Array.isReadonlyArrayEmpty(Array.drop(task.waitsFor, 1)) ? "has" : "have"} landed`;
  return Array.join(
    [
      `## ${task.id} · ${task.title}`,
      bullets([
        `Branch: ${task.branch}, on ${task.onBranch}${waits}`,
        `Model: ${task.model}, ${task.reasoning} reasoning`,
        `Viewer: ${task.viewer}`,
      ]),
      task.doneWhen,
      `Spec sections:\n${bullets(
        Array.map(task.specSections, ({ id, path, range }) =>
          Option.match(Option.fromNullOr(range), {
            onNone: () => id,
            onSome: ({ end, start }) => `${id} · ${path} lines ${start}–${end}`,
          }),
        ),
      )}`,
      Array.isReadonlyArrayEmpty(task.files)
        ? "Files the plan expects: none."
        : `Files the plan expects:\n${bullets(task.files)}`,
      `End every commit with:\n${Array.join(task.trailers, "\n")}`,
    ],
    "\n\n",
  );
};

/**
 * The brief `prd brief` prints (see `spec.cli.prd-brief`): one part per task of `ids`, in that
 * order, blank-line separated. With `steps`, a `---` line follows after a blank line and then
 * the steps as they are, with nothing added before or after them. Without, it ends with the last
 * task's trailers and no newline.
 */
export const briefOf = (
  trace: Pick<Trace, "baseBranch" | "prd" | "spec" | "tasks">,
  ids: ReadonlyArray<TaskId>,
  options: BriefOptions,
): string => {
  const plan = Array.join(Array.map(briefDataOf(trace, ids, options), formatBriefTask), "\n\n");
  return Option.match(Option.fromNullOr(options.steps), {
    onNone: () => plan,
    onSome: (steps) => `${plan}\n\n---\n\n${steps}`,
  });
};
