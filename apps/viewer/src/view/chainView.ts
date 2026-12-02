import type { Trace, TraceSection, TraceTask } from "@prddd/contract";
import { Mount as UiMount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, Effect, Option, Record, Stream, String } from "effect";

import { nodeSearchOf } from "../highlight.ts";
import { Message } from "../message.ts";
import { NO_NOTES, ofTask, type Notes } from "../notes.ts";
import { ranOf, statusWordOf } from "../reader.ts";
import type { SearchResult } from "../search.ts";
import {
  ChainRow,
  chainCountsOf,
  runLabelOf,
  type TaskChain,
  type TaskRow,
} from "../task-chain.ts";
import { Node } from "../trace.ts";
import { isTaskDimmed } from "../wires.ts";
import type { Chain } from "../trace.ts";
import { dotView, gateView, labelView } from "../ui/marks.ts";
import { modelChipView } from "./modelView.ts";
import { fieldView, titleView, withSearched } from "./nodeView.ts";
import { noteCountView } from "./noteView.ts";

/**
 * Brings the focused task's row to the middle of the stacks pane. The column is keyed by its
 * focus, so a new focus is a new column and the mount runs again.
 */
export const ScrollChainToFocus = UiMount.makeStream(
  "ScrollChainToFocus",
  { args: {} },
  (element: HTMLElement) =>
    Stream.fromEffectDrain(
      Effect.sync(() =>
        Option.map(Option.fromNullOr(element.querySelector("[data-focus]")), (row) =>
          row.scrollIntoView({ block: "center", inline: "nearest" }),
        ),
      ),
    ),
);

/** The spec sections of the trace, by ID. */
const specSectionsOf = (trace: Trace): Record.ReadonlyRecord<string, TraceSection> =>
  Record.fromIterableWith(trace.spec.sections, (section) => [section.id, section]);

/** Each spec section the task builds: its title, and under it its summary when the index has one. */
const specsView = (
  h: Html.H<Message>,
  task: TraceTask,
  sections: Record.ReadonlyRecord<string, TraceSection>,
) =>
  h.span.class("chain-specs").children(
    Array.map(task.specSections, (id) =>
      h.span
        .class("chain-spec")
        .attr("data-chain-spec", id)
        .children(
          h.span.class("chain-spec-title").children(
            Option.getOrElse(
              Option.map(Record.get(sections, id), (section) => section.title),
              () => id,
            ),
          ),
          Option.getOrUndefined(
            Option.map(
              Option.flatMap(Record.get(sections, id), (section) =>
                Option.fromNullOr(section.summary),
              ),
              (summary) => h.span.class("chain-spec-summary").children(summary),
            ),
          ),
        ),
    ),
  );

/** A task in the column: a button that opens its detail and focuses the column on it. */
const taskRowView = (
  h: Html.H<Message>,
  task: TraceTask,
  row: TaskRow,
  sections: Record.ReadonlyRecord<string, TraceSection>,
  isShowingModels: boolean,
  maybeChain: Option.Option<Chain>,
  results: ReadonlyArray<SearchResult>,
  maybeActive: Option.Option<Node>,
  notes: Notes,
) => {
  const node: Node = { id: task.id, kind: "task" };
  const search = nodeSearchOf(results, maybeActive, node);
  const isDone = task.status === "done" || task.status === "landed";
  // It carries `data-task` as a chip does, so a search result or a link scrolls to it.
  return withSearched(
    h.button
      .key(`chain-task-${task.id}`)
      .attr("type", "button")
      .class("chain-task")
      .attr("data-task", task.id)
      .attr("data-chain-task", task.id)
      .attr("data-side", row.side)
      .attr("data-wire", `task:${task.id}`)
      .attr("title", `${task.id} · ${task.title} · ${statusWordOf(task.status)}`),
    search,
  )
    .attrs({
      "data-focus": row.side === "focus" ? "" : undefined,
      "data-done": isDone ? "" : undefined,
      "data-gated": task.gate.required ? "" : undefined,
      "data-dimmed": isTaskDimmed(maybeChain, task.id) ? "" : undefined,
    })
    .on("click", Message.ClickedChip({ id: task.id }))
    .on("mouseenter", Message.HoveredNode({ node }))
    .on("mouseleave", Message.LeftNode())
    .on("focus", Message.HoveredNode({ node }))
    .on("blur", Message.LeftNode())
    .children(
      h.span.class("chain-task-head").children(
        dotView(h, task.status),
        h.span.class("chain-task-id").children(fieldView(h, search, "id", task.id)),
        h.span.class("chain-task-title").children(titleView(h, search, task.title)),
        // The dot is hidden from assistive technology; the status is said in words.
        h.span
          .class("chain-task-status")
          .attr("data-chain-status", "")
          .children(statusWordOf(task.status)),
        noteCountView(h, task.id, ofTask(notes, task.id)),
        task.gate.required && gateView(h),
        isShowingModels && modelChipView(h, ranOf(task)),
      ),
      Array.match(row.needs, {
        onEmpty: () => null,
        onNonEmpty: (needs) =>
          h.span
            .class("chain-task-needs")
            .attr("data-chain-needs", Array.join(needs, " "))
            .children(`needs ${Array.join(needs, ", ")}`),
      }),
      specsView(h, task, sections),
    );
};

/** A run of finished tasks: one row while it is closed, its tasks over a slim bar while it is open. */
const runView = (
  h: Html.H<Message>,
  run: typeof ChainRow.cases.Run.Type,
  taskRows: ReadonlyArray<ReturnType<typeof taskRowView>>,
) => {
  const label = runLabelOf(run.tasks);
  const range = String.replace(/ · .*$/u, "")(label);
  const button = h.button
    .key(`chain-run-${run.first}`)
    .attr("type", "button")
    .class("chain-run")
    .attr("data-chain-run", run.first)
    .attr("data-side", run.side)
    .attr("aria-expanded", `${run.isOpen}`)
    .on("click", Message.ClickedChainRun({ first: run.first }));
  return run.isOpen
    ? Array.append(taskRows, button.children(`Fold ${range}`))
    : [
        button
          .attr("data-wire", `run:${run.first}`)
          // A closed run stands for its tasks, as a folded segment does, so a search finds it.
          .attr(
            "data-holds",
            Array.join(
              Array.map(run.tasks, (task) => task.id),
              " ",
            ),
          )
          .children(dotView(h, "done"), label),
      ];
};

/** Over the column, where the count and legend are over the diagram. */
const chainTopView = (h: Html.H<Message>, task: TraceTask, chain: TaskChain) =>
  h.div
    .class("stacks-top")
    .attr("data-chain-summary", "")
    .children(
      h.div.class("col-head").children(labelView(h, `Chain · ${task.id} · ${task.title}`)),
      h.div
        .class("stacks-legend")
        .children(
          h.span.attr("data-chain-counts", "").children(chainCountsOf(chain)),
          h.button
            .attr("type", "button")
            .class("btn")
            .attr("data-all-stacks", "")
            .on("click", Message.ClickedAllStacks())
            .children("All stacks"),
        ),
    );

/**
 * One task's chain in the stacks pane: the tasks it needs below it and the tasks that need it
 * above, read up from the base branch as the diagram is. The rows are drawn top first, so the
 * first task needed is last, next to the bar.
 */
export const chainView = (
  h: Html.H<Message>,
  trace: Trace,
  chain: TaskChain,
  isShowingModels: boolean,
  maybeChain: Option.Option<Chain>,
  results: ReadonlyArray<SearchResult>,
  maybeActive: Option.Option<Node>,
  notes: Notes = NO_NOTES,
) => {
  const tasks = Record.fromIterableWith(trace.tasks, (task) => [task.id, task]);
  const sections = specSectionsOf(trace);
  const taskView = (row: TaskRow) =>
    Array.map(Array.fromOption(Record.get(tasks, row.id)), (task) =>
      taskRowView(h, task, row, sections, isShowingModels, maybeChain, results, maybeActive, notes),
    );
  const rows = Array.flatMap(Array.reverse(chain.rows), (row) =>
    ChainRow.match(row, {
      Run: (run) => runView(h, run, Array.flatMap(Array.reverse(run.tasks), taskView)),
      Task: ({ row: task }) => taskView(task),
    }),
  );
  return Array.append(
    Array.map(Array.fromOption(Record.get(tasks, chain.focus)), (task) =>
      chainTopView(h, task, chain),
    ),
    h.div
      .key(`chain-${chain.focus}`)
      .class("chain")
      .attr("data-chain", chain.focus)
      .onMount(ScrollChainToFocus())
      .children(rows),
  );
};
