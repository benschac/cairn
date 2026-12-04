import type { ManifestTask, TaskStatus } from "@prddd/contract";
import { stackRowsOf } from "@prddd/core/status-tree";
import { Array, Option, String } from "effect";

/** A planned task with the status `derive` gives it, which the manifest does not hold. */
export type StatusedTask = ManifestTask & { readonly status: TaskStatus };

/**
 * What `stackLines` says about a task besides its place in a stack: whether to mark it `new`,
 * whether to name its branch after its title, and a note to end its line with.
 */
export interface StackOptions {
  readonly branch?: boolean;
  readonly isNew?: (task: StatusedTask) => boolean;
  readonly note?: (task: StatusedTask) => Option.Option<string>;
}

export const lineOfTask = (
  task: StatusedTask,
  depth: number,
  { branch = false, isNew = () => false, note = () => Option.none() }: StackOptions,
) =>
  Array.join(
    Array.getSomes([
      Option.some(`${String.repeat(2 + 2 * depth)(" ")}${task.id}`),
      Option.some(task.status),
      Option.some(task.title),
      Option.liftPredicate(task.branch, () => branch),
      Option.some(`${task.model}/${task.reasoning}`),
      Option.liftPredicate("GATE", () => task.humanGate.required),
      Option.liftPredicate("new", () => isNew(task)),
      note(task),
    ]),
    "  ",
  );

/**
 * The plan's tasks as `prd status` prints them: a tree per stack, each task under its parent and its children together,
 * with its status, title, model and reasoning, `GATE` when a human gates it, and `new` when
 * `isNew` says so. Stacks are numbered in the order of their first task. Every task is printed
 * once, under the first task of the chain of its parents that is in the manifest.
 */
export const stackLines = (
  tasks: ReadonlyArray<StatusedTask>,
  options: StackOptions = {},
): ReadonlyArray<string> =>
  withStackHeaders(stackRowsOf(tasks), ({ task, depth }) => lineOfTask(task, depth, options));

/**
 * One line per row, with a `Stack N` line before the first row of each stack. `N` is the row's
 * `stack`, which `stackRowsOf` numbers in display order, for `prd status` and a dry run alike.
 */
export const withStackHeaders = <R extends { readonly stack: number }>(
  rows: ReadonlyArray<R>,
  lineOf: (row: R) => string,
): ReadonlyArray<string> =>
  Array.flatMap(rows, (row, at) =>
    Option.exists(Array.get(rows, at - 1), (previous) => previous.stack === row.stack)
      ? [lineOf(row)]
      : [`Stack ${row.stack}`, lineOf(row)],
  );

/** What a dry run reports: what the plan holds and the planner that wrote it. */
export interface PlanTotals {
  /** The CLI when the source is `cli`, the provider when it is `api`. */
  readonly agent: string;
  readonly errors: number;
  readonly flags: number;
  readonly model: string;
  /** The IDs a part run named; the line says so. None for a run of the whole PRD. */
  readonly part?: ReadonlyArray<string>;
  readonly sections: number;
  readonly seconds: number;
  readonly source: string;
  readonly tasks: number;
}

const partSuffix = (part: ReadonlyArray<string>) =>
  Array.isReadonlyArrayNonEmpty(part) ? ` in part ${Array.join(part, ", ")}` : "";

/** The last line of `prd plan --dry-run` (`spec.planning.dry-run`), which a part run ends with `in part <ids>`. */
export const totalsLine = (totals: PlanTotals) =>
  `planned ${totals.sections} sections, ${totals.tasks} tasks, ${totals.errors} lint errors, ${totals.flags} flags in ${totals.seconds}s with ${totals.source} ${totals.agent} ${totals.model}${partSuffix(Option.getOrElse(Option.fromUndefinedOr(totals.part), () => []))}`;
