import { SectionId, type PrdSectionId, type Trace, type TraceTask } from "@prddd/contract";
import type { Html } from "@effect/ui/html";
import { Array, Option, String } from "effect";

import { styleText } from "../effect-ui/attributes.ts";
import { disclosureView } from "../effect-ui/controls.ts";
import { Message } from "../message.ts";
import type { LedgerFilter } from "../model.ts";
import { coverageOf, statusWordOf } from "../reader.ts";
import {
  filteredRows,
  ledgerOf,
  requirementTextOf,
  type LedgerRow,
  type RowState,
} from "../reading.ts";
import { sectionStatusOf } from "../trace.ts";
import { dotView, labelView, tagView } from "../ui/marks.ts";
import { summaryContentOf } from "./specPaneView.ts";

const FILTERS: ReadonlyArray<{ readonly value: LedgerFilter; readonly label: string }> = [
  { label: "All", value: "all" },
  { label: "Open", value: "open" },
  { label: "Landed", value: "landed" },
];

const stateWordOf = (state: RowState): string =>
  state === "landed" ? "Landed" : state === "open" ? "Open" : "No tasks";

/** The tasks of a row: ID, title and status, one per line. */
const tasksCellView = (h: Html.H<Message>, tasks: ReadonlyArray<TraceTask>) =>
  Array.match(tasks, {
    onEmpty: () => h.span.class("ledger-none").children("None yet"),
    onNonEmpty: (some) =>
      h.ul
        .class("ledger-tasks")
        .children(
          Array.map(some, (task) =>
            h.li
              .attr("data-ledger-task", task.id)
              .children(
                dotView(h, task.status),
                h.code.children(task.id),
                h.span.class("ledger-task-title").children(task.title),
                h.span.class("ledger-task-status").children(statusWordOf(task.status)),
              ),
          ),
        ),
  });

/** A task's evidence: a button per commit that opens it in the code view, or why there is none. */
const taskEvidenceView = (h: Html.H<Message>, task: TraceTask) =>
  h.li.class("ledger-evidence-task").children(
    h.button
      .attr("type", "button")
      .class("ledger-link")
      .attr("data-ledger-open-task", task.id)
      .on("click", Message.ClickedTask({ id: task.id }))
      .children(tagView(h, "task", task.id), h.span.children(task.title)),
    Array.match(task.commits, {
      onEmpty: () =>
        h.p.class("ledger-none").children(`No commit yet: ${statusWordOf(task.status)}.`),
      onNonEmpty: (commits) =>
        h.ul.class("ledger-commits").children(
          Array.map(commits, (commit) =>
            h.li.children(
              h.button
                .attr("type", "button")
                .class("ledger-link")
                .attr("data-ledger-commit", commit.sha)
                .attr("aria-label", `Open commit ${String.slice(0, 8)(commit.sha)} of ${task.id}`)
                .on(
                  "click",
                  Message.ClickedOpenCode({ id: task.id, maybeSha: Option.some(commit.sha) }),
                )
                .children(
                  tagView(h, "sha", String.slice(0, 8)(commit.sha)),
                  h.span.children(commit.subject),
                ),
            ),
          ),
        ),
    }),
  );

/** An open row's detail: the requirement its work implements, the spec's summary and the commits. */
const rowDetailView = (h: Html.H<Message>, trace: Trace, row: LedgerRow) =>
  h.div.class("ledger-detail-body").children(
    h.section.children(
      labelView(h, "Source requirement"),
      Array.match(row.requirements, {
        onEmpty: () => h.p.class("ledger-none").children("The section as a whole."),
        onNonEmpty: (ids) =>
          h.ul
            .class("ledger-requirements")
            .children(
              Array.map(ids, (id) =>
                h.li.children(
                  h.button
                    .attr("type", "button")
                    .class("ledger-link ledger-requirement")
                    .attr("data-ledger-requirement", id)
                    .on("click", Message.ClickedLedgerRequirement({ id }))
                    .children(requirementTextOf(trace, id)),
                ),
              ),
            ),
      }),
      Option.getOrUndefined(
        Option.map(row.maybeSummary, (summary) =>
          h.p.class("ledger-summary").children(summaryContentOf(h, summary)),
        ),
      ),
    ),
    h.section.children(
      labelView(h, "Evidence"),
      Array.match(row.tasks, {
        onEmpty: () => h.p.class("ledger-none").children("No task builds this yet."),
        onNonEmpty: (tasks) =>
          h.ul
            .class("ledger-evidence")
            .children(Array.map(tasks, (task) => taskEvidenceView(h, task))),
      }),
    ),
  );

/** A row and, while it is open, the row under it with its detail. */
const rowView = (h: Html.H<Message>, trace: Trace, row: LedgerRow, isOpen: boolean) =>
  disclosureView(h, {
    id: `ledger-${row.key}`,
    isOpen,
    onToggle: () => Message.ClickedLedgerRow({ key: row.key }),
    view: ({ button, panel }) => [
      h.tr
        .class("ledger-row")
        .attr("data-ledger-row", row.key)
        .children(
          h.th
            .attr("scope", "row")
            .children(
              button(h.button.class("ledger-disclosure")).children(
                h.span.class("ledger-arrow").attr("aria-hidden", "true").children("›"),
                summaryContentOf(h, row.title),
              ),
            ),
          h.td.children(tasksCellView(h, row.tasks)),
          h.td.children(
            h.span
              .class("ledger-state")
              .attr("data-state", row.state)
              .children(stateWordOf(row.state)),
          ),
          h.td.class("ledger-landed").children(`${row.landed} / ${Array.length(row.tasks)}`),
        ),
      isOpen &&
        panel(h.tr.class("ledger-detail").attr("data-ledger-detail", row.key)).children(
          h.td.attr("colspan", "4").children(rowDetailView(h, trace, row)),
        ),
    ],
  });

/** The filter buttons: which rows show. */
const filtersView = (h: Html.H<Message>, filter: LedgerFilter) =>
  h.div
    .class("seg")
    .attr("role", "group")
    .attr("aria-label", "Filter spec sections")
    .children(
      Array.map(FILTERS, (option) =>
        h.button
          .attr("type", "button")
          .attr("data-ledger-filter", option.value)
          .attr("aria-pressed", `${option.value === filter}`)
          .on("click", Message.ClickedLedgerFilter({ filter: option.value }))
          .children(option.label),
      ),
    );

const sectionLedgerView = (
  h: Html.H<Message>,
  trace: Trace,
  id: PrdSectionId,
  filter: LedgerFilter,
  maybeRow: Option.Option<string>,
) => {
  const ledger = ledgerOf(trace, id);
  const rows = filteredRows(ledger.rows, filter);
  const percent = ledger.tasks === 0 ? 0 : (ledger.landed * 100) / ledger.tasks;
  return [
    h.header.class("ledger-head").children(
      labelView(h, "Implementation ledger"),
      h.h2
        .class("ledger-title")
        .attr("data-ledger-section", id)
        .children(requirementTextOf(trace, id)),
      // A section with no rows has no progress and nothing to filter.
      Array.isReadonlyArrayNonEmpty(ledger.rows) &&
        h.div.class("ledger-toolbar").children(
          h.div.class("ledger-progress").children(
            h.span
              .attr("data-ledger-count", "")
              .children(`${ledger.landed} of ${ledger.tasks} tasks landed`),
            h.div
              .class("meter")
              .attr("role", "meter")
              .attr("aria-label", "Tasks landed")
              .attr("aria-valuemin", "0")
              .attr("aria-valuemax", `${ledger.tasks}`)
              .attr("aria-valuenow", `${ledger.landed}`)
              .children(h.div.attr("style", styleText({ width: `${percent}%` }))),
          ),
          filtersView(h, filter),
        ),
    ),
    Array.isReadonlyArrayEmpty(ledger.rows)
      ? h.p
          .class("ledger-empty")
          .children(
            Option.getOrElse(
              Option.flatMap(sectionStatusOf(trace, SectionId.make(id)), coverageOf),
              () => "No spec section or task implements this section yet.",
            ),
          )
      : h.div.class("ledger-scroll").children(
          h.table.class("ledger-table").children(
            h.caption.children(
              `Spec sections · ${Array.length(rows)} of ${Array.length(ledger.rows)}`,
            ),
            h.thead.children(
              h.tr.children(
                h.th.attr("scope", "col").children("Spec section"),
                h.th.attr("scope", "col").children("Tasks"),
                h.th.attr("scope", "col").children("Status"),
                h.th.attr("scope", "col").children("Landed"),
              ),
            ),
            h.tbody.children(
              Array.match(rows, {
                onEmpty: () => [
                  h.tr.children(
                    h.td
                      .attr("colspan", "4")
                      .class("ledger-none")
                      .children("No spec section matches this filter."),
                  ),
                ],
                onNonEmpty: (shown) =>
                  Array.flatMap(shown, (row) =>
                    rowView(h, trace, row, Option.contains(maybeRow, row.key)),
                  ),
              }),
            ),
          ),
        ),
  ];
};

/**
 * The ledger: the current section's implementation work as a table, one row per spec section
 * that implements it and a last row for tasks that name no spec section. Each row lists its
 * tasks with their status and how many landed; opening a row shows the requirement it builds and
 * a link to each commit. All, Open and Landed choose the rows. The totals count a task once.
 */
export const ledgerView = (
  h: Html.H<Message>,
  trace: Trace,
  maybeCurrent: Option.Option<PrdSectionId>,
  filter: LedgerFilter,
  maybeRow: Option.Option<string>,
) =>
  h.section
    .class("ledger")
    .attr("aria-label", "Implementation ledger")
    .attr("data-ledger", "")
    .children(
      Option.match(maybeCurrent, {
        onNone: () => [
          h.p.class("ledger-empty").children("Choose a section to see its implementation work."),
        ],
        onSome: (id) => sectionLedgerView(h, trace, id, filter, maybeRow),
      }),
    );
