import { LinkFromPath, SessionId, formatStatements, formatTrailers } from "@prddd/contract";
import type {
  BriefRange,
  BriefSpecSection,
  BriefTask,
  TaskId,
  Trace,
  TraceTask,
} from "@prddd/contract";
import { Array, MutableHashMap, Number, Option, Order, Record, Schema, String, pipe } from "effect";

import { sectionsOf } from "./sections.ts";
import { TaskIdOrder } from "./stacks.ts";

export type { BriefRange, BriefSpecSection, BriefTask };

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
  // A CRLF file keeps a \r on each heading line, which the heading matcher does not skip. The line
  // numbers are the same either way.
  const sections = sectionsOf(String.replaceAll("\r\n", "\n")(markdown));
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

/**
 * The root of the stack a task is on, as `stacksOf` places it: a task whose `parent` is `null`,
 * names no task or is itself; in a cycle of parents, the task with the lowest id. It walks up by
 * parent links one at a time, so a chain of any length is fine.
 */
const stackRootOf = (
  byId: Record.ReadonlyRecord<string, Pick<TraceTask, "id" | "parent">>,
  task: TaskId,
): TaskId => {
  const seen = MutableHashMap.empty<TaskId, number>();
  const path: Array<TaskId> = [];
  let at = task;
  // loop: walks up the parent links to a root or back into the path, however long the chain is.
  for (;;) {
    MutableHashMap.set(seen, at, path.length);
    path.push(at);
    const above = pipe(
      Record.get(byId, at),
      Option.flatMapNullishOr(({ parent }) => parent),
      Option.filter((next) => next !== at && Record.has(byId, next)),
    );
    if (Option.isNone(above)) return at;
    const back = MutableHashMap.get(seen, above.value);
    if (Option.isSome(back)) {
      return Option.getOrElse(
        Array.head(Array.sort(Array.drop(path, back.value), TaskIdOrder)),
        () => at,
      );
    }
    at = above.value;
  }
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
  const byId = Record.fromIterableWith(trace.tasks, (task) => [task.id, task]);
  const roots = MutableHashMap.empty<TaskId, TaskId>();
  const rootOf = (task: TaskId): TaskId =>
    Option.getOrElse(MutableHashMap.get(roots, task), () => {
      const root = stackRootOf(byId, task);
      MutableHashMap.set(roots, task, root);
      return root;
    });
  const sameStack = (a: TaskId, b: TaskId) => rootOf(a) === rootOf(b);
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
): string => briefMarkdownOf(briefDataOf(trace, ids, options), options.steps);

/**
 * The markdown of a brief from the data `briefDataOf` already gave, for a caller that needs both:
 * `briefOf` is this over `briefDataOf`, so the two are the same text.
 */
export const briefMarkdownOf = (tasks: ReadonlyArray<BriefTask>, steps: string | null): string => {
  const plan = Array.join(Array.map(tasks, formatBriefTask), "\n\n");
  return Option.match(Option.fromNullOr(steps), {
    onNone: () => plan,
    onSome: (text) => `${plan}\n\n---\n\n${text}`,
  });
};
