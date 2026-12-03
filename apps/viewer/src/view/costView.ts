import type { AccountAllowance, SectionId, SessionUsage, Trace, TraceTask } from "@prddd/contract";
import type { Html } from "@effect/ui/html";
import { Array, DateTime, Option, String } from "effect";

import {
  UNAVAILABLE,
  allowanceOf,
  allowanceTextOf,
  cardCostOf,
  cardCostTextOf,
  compactOf,
  moneyText,
  coverageTextOf,
  percentText,
  sessionCostTextOf,
  shareTextOf,
  summaryOf,
  usdText,
  type CostLine,
} from "../cost.ts";
import { disclosureView } from "../effect-ui/controls.ts";
import { Message } from "../message.ts";
import { labelView } from "../ui/marks.ts";

const SHORT_SESSION = 8;

/**
 * A task row's estimate, a button beside the row, not in it: a button holds no button. A click, and
 * Enter or Space, open the task's detail with its cost block expanded.
 */
export const costButtonView = (h: Html.H<Message>, task: TraceTask) =>
  h.button
    .attr("type", "button")
    .class("row-cost")
    .attr("data-task-cost", task.id)
    .attr("aria-label", `${compactOf(task.usage)} for ${task.id}`)
    .on("click", Message.ClickedCostEstimate({ id: task.id }))
    .on(
      "keydown",
      ({ key }) =>
        Array.contains(["Enter", " "], key)
          ? Message.ClickedCostEstimate({ id: task.id })
          : undefined,
      { preventDefault: true },
    )
    .children(compactOf(task.usage));

const tokensText = (usage: SessionUsage["byModel"][number]): string =>
  Array.join(
    Array.getSomes([
      Option.some(`${usage.input} input`),
      Option.some(`${usage.cachedInput} cached`),
      Option.some(`${usage.output} output`),
      Option.map(Option.fromNullOr(usage.reasoningTokens), (tokens) => `${tokens} reasoning`),
      Option.map(Option.fromNullOr(usage.cacheWrite), (tokens) => `${tokens} cache write`),
    ]),
    ", ",
  );

const sessionView = (h: Html.H<Message>, session: SessionUsage) =>
  h.li
    .key(session.session)
    .attr("data-cost-session", session.session)
    .children(
      h.p.children(
        `${session.purpose} · session ${String.slice(0, SHORT_SESSION)(session.session)} · ${shareTextOf(session.share)} · ${sessionCostTextOf(session)}`,
      ),
      h.ul(
        Array.map(session.byModel, (usage) =>
          h.li
            .attr("data-cost-model", usage.model)
            .children(
              `${usage.model} · ${Option.getOrElse(Option.fromNullOr(usage.reasoning), () => "reasoning unknown")}: ${tokensText(usage)}`,
            ),
        ),
      ),
      Option.getOrUndefined(
        Option.map(Option.fromNullOr(session.billed), (billed) =>
          h.p.attr("data-cost-billed", "").children(`Billed ${usdText(billed)}`),
        ),
      ),
    );

const accountView = (h: Html.H<Message>, account: ReadonlyArray<AccountAllowance>) =>
  Array.match(account, {
    onEmpty: () => undefined,
    onNonEmpty: (allowances) =>
      h.div
        .attr("data-cost-account", "")
        .children(
          labelView(h, "Account (all use)"),
          h.ul(
            Array.map(allowances, (allowance) =>
              h.li.children(
                `${allowance.allowance}: ${percentText(allowance.usedPercent)} used across every device and product, resets ${DateTime.formatIso(allowance.resetsAt)}`,
              ),
            ),
          ),
        ),
  });

const breakdownView = (
  h: Html.H<Message>,
  task: TraceTask,
  account: ReadonlyArray<AccountAllowance>,
) => {
  const usage = task.usage;
  const estimate = usage.apiEstimate;
  return h.div.attr("data-cost-breakdown", "").children(
    Array.match(usage.sessions, {
      onEmpty: () => h.p.children("No session of this task reported usage."),
      onNonEmpty: (sessions) => h.ul(Array.map(sessions, (session) => sessionView(h, session))),
    }),
    Option.getOrUndefined(
      Option.map(Option.fromNullOr(usage.billed.usd), (billed) =>
        h.p
          .attr("data-cost-billed-total", "")
          .children(
            `Billed ${usdText(billed)}${usage.billed.unknownAttempts > 0 ? ` · ${usage.billed.unknownAttempts} attempts with no cost reported` : ""}`,
          ),
      ),
    ),
    Option.getOrUndefined(
      Option.map(Option.fromNullOr(usage.allocated), (allocated) =>
        h.p
          .attr("data-cost-allocated", "")
          .children(
            `Allocated subscription cost ${Option.match(Option.fromNullOr(allocated.usd), { onNone: () => "unknown", onSome: (usd) => moneyText(usd, allocated.currency) })} (${allocated.method}${allocated.provisional ? ", provisional" : ""})`,
          ),
      ),
    ),
    Array.map(usage.allowance, (share) =>
      h.p.attr("data-cost-allowance", share.allowance).children(
        Option.match(Option.fromNullOr(share.percent), {
          onNone: () => `${share.label}: not attributable. ${share.note}`,
          onSome: (percent) =>
            `${allowanceTextOf({ label: share.label, percent })}, resets ${DateTime.formatIso(share.resetsAt)}. ${share.note}`,
        }),
      ),
    ),
    Array.map(estimate.sources, (source) =>
      h.p
        .attr("data-cost-source", source.model)
        .children(`Rate for ${source.model}: ${source.source}, effective ${source.effective}`),
    ),
    Array.map(estimate.assumptions, (assumption) =>
      h.p.attr("data-cost-assumption", "").children(`Assumes: ${assumption}`),
    ),
    Array.map(estimate.excluded, (excluded) =>
      h.p.attr("data-cost-excluded", "").children(`Excludes: ${excluded}`),
    ),
    h.p
      .attr("data-cost-coverage", "")
      .children(`${estimate.coverage.priced} of ${estimate.coverage.calls} calls priced`),
    accountView(h, account),
  );
};

/**
 * The detail panel's `Usage and cost` block: the estimate and the allowance consumed on its
 * header, and, expanded, each session, the rates behind the estimate and what it leaves out.
 */
export const usageBlockView = (
  h: Html.H<Message>,
  trace: Trace,
  task: TraceTask,
  isOpen: boolean,
) =>
  h.section
    .attr("data-detail-part", "usage")
    .attr("data-usage-block", "")
    .children(
      labelView(h, "Usage and cost"),
      disclosureView(h, {
        id: "usage-block",
        isOpen,
        onToggle: () => Message.ClickedUsageBlock(),
        view: ({ button, panel }) => [
          button(h.button.class("btn").attr("data-usage-summary", "")).children(summaryOf(task)),
          isOpen ? panel(h.div).children(breakdownView(h, task, trace.account)) : undefined,
        ],
      }),
    );

/** A spec card's total: `API est. $0.42`, with its coverage when it is partial. Nothing when no task is priced. */
export const cardCostView = (h: Html.H<Message>, tasks: ReadonlyArray<TraceTask>) =>
  Option.map(cardCostTextOf(cardCostOf(tasks)), (text) =>
    h.span.class("card-cost").attr("data-card-cost", "").children(text),
  );

const lineText = (line: CostLine): string =>
  `${line.task} · ${line.purpose} session ${String.slice(0, SHORT_SESSION)(line.session)} · ${shareTextOf(line.share)} · ${Option.match(line.usd, { onNone: () => UNAVAILABLE, onSome: (usd) => `API est. ${usdText(usd)}` })}`;

const allowanceUseView = (h: Html.H<Message>, tasks: ReadonlyArray<TraceTask>) =>
  Array.map(allowanceOf(tasks), (use) =>
    h.p
      .attr("data-card-allowance", use.allowance)
      .children(`${allowanceTextOf(use)}, resets ${DateTime.formatIso(use.resetsAt)}`),
  );

/**
 * Beside a card's header: a disclosure that lists the tasks and sessions behind the total. Cards
 * can overlap, so the pane never adds their totals. Nothing for a card with no session.
 */
export const cardCostListView = (
  h: Html.H<Message>,
  sectionId: SectionId,
  tasks: ReadonlyArray<TraceTask>,
  isOpen: boolean,
) => {
  const cost = cardCostOf(tasks);
  return Array.match(cost.lines, {
    onEmpty: () => undefined,
    onNonEmpty: (lines) =>
      disclosureView(h, {
        id: `card-cost-${sectionId}`,
        isOpen,
        onToggle: () => Message.ClickedCardCost({ id: sectionId }),
        view: ({ button, panel }) =>
          h.div
            .class("card-cost-list")
            .attr("data-card-cost-list", sectionId)
            .children(
              button(h.button.class("btn")).children("Cost by task"),
              isOpen
                ? panel(h.div).children(
                    h.p.children(coverageTextOf(cost)),
                    h.ul(
                      Array.map(lines, (line) =>
                        h.li
                          .attr("data-card-cost-line", `${line.task}:${line.session}`)
                          .children(lineText(line)),
                      ),
                    ),
                    allowanceUseView(h, tasks),
                  )
                : undefined,
            ),
      }),
  });
};
