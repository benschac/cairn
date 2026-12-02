import type { PrdSectionId, Trace } from "@prddd/contract";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, Match, Option, Record } from "effect";

import { focusTaskOf } from "../arrows.ts";
import { styleText } from "../effect-ui/attributes.ts";
import { linkOf, passageButtonOf, pathOfLink, trailLinkOf } from "../links.ts";
import { Message } from "../message.ts";
import { copiedLinkOf, copiedSectionOf } from "../clipboard.ts";
import { roomReaders, type Model } from "../model.ts";
import { previewedNodeOf } from "../menu.ts";
import { notesFor } from "../notes.ts";
import { activeNodeOf, resultsOf } from "../search.ts";
import { currentOf, holdingSectionsOf, searchedSectionOf } from "../reader.ts";
import { markedItemsOf } from "../trace.ts";
import { chainKeyOf, taskChainOf, type TaskChain } from "../task-chain.ts";
import { Resize } from "../panes.ts";
import { NO_RESOLVED, type DocLinkTarget } from "../hosted/docLinks.ts";
import { NO_DISCUSSION_VIEW, type DiscussionView } from "../hosted/discussion.ts";
import { isCommentNode, planNodeOf } from "../detail.ts";
import { NO_APPROVALS, approvalsViewOf } from "../hosted/view/planSourceView.ts";
import { detailView } from "./detailView.ts";
import { evidenceView } from "./evidenceView.ts";
import { ledgerView } from "./ledgerView.ts";
import { outlineView } from "./outlineView.ts";
import { linkNoticeView } from "./linkNoticeView.ts";
import { dividerView, DIVIDER_WIDTH, STACKS_HANDLE_WIDTH } from "./dividerView.ts";
import { prdPaneView } from "./prdPaneView.ts";
import { specPaneView } from "./specPaneView.ts";
import { stackChipsView } from "./stackChipsView.ts";
import { topBarView } from "./topBarView.ts";
import { MeasureWires, WIRES_ATTRIBUTE, wiresView } from "./wiresView.ts";

/** The roots of the stacks whose trunk is open. */
const unfoldedRootsOf = (unfolded: Record.ReadonlyRecord<string, boolean>): ReadonlyArray<string> =>
  Record.keys(Record.filter(unfolded, (isUnfolded) => isUnfolded));

/**
 * What the body's `data-wires` holds: the current section, the chip style, the unfolded roots and
 * the tasks of a chain the stacks pane shows.
 */
const wiresAttributeOf = (
  maybeCurrent: Option.Option<string>,
  isShowingModels: boolean,
  unfolded: Record.ReadonlyRecord<string, boolean>,
  maybeTaskChain: Option.Option<TaskChain>,
): string =>
  Array.join(
    Array.flatten([
      [Option.getOrElse(maybeCurrent, () => ""), isShowingModels ? "models" : "plain"],
      Array.match(unfoldedRootsOf(unfolded), {
        onEmpty: () => [],
        onNonEmpty: (roots) => [Array.join(roots, " ")],
      }),
      // A chain shown, or a run opened in it, moves every row without resizing a pane.
      Array.map(Option.toArray(maybeTaskChain), (chain) => `chain ${chainKeyOf(chain)}`),
    ]),
    "|",
  );

/**
 * The IDs the PRD pane marks, as one string so the pane's memoised body compares it by value: the
 * section or item a spec card's chip named, and the items a hovered task builds.
 */
const markedOf = (trace: Trace, model: Model): string =>
  Array.join(
    Array.appendAll(
      Array.appendAll(
        Option.toArray(model.reader.maybeMarked),
        Option.toArray(model.reader.maybeLinkedStatement),
      ),
      markedItemsOf(trace, model.maybeHovered),
    ),
    " ",
  );

/**
 * The PRD sections shown open for what a person named, as one string: the section that holds the
 * statement a link opened, and the one that holds the item or statement a PRD ID named. Hovering
 * a task marks items too but opens nothing.
 */
const heldOf = (trace: Trace, model: Model): string =>
  Array.join(
    holdingSectionsOf(
      trace,
      Array.appendAll(
        Option.toArray<string>(model.reader.maybeMarked),
        Option.toArray<string>(model.reader.maybeLinkedStatement),
      ),
    ),
    " ",
  );

/** The least empty room after the stacks pane's handle, in pixels. */
export const TRAILING_ROOM = 320;

/**
 * The plan screen: a top bar over the panes. The window does not scroll; each pane has its own
 * scroll. The current section is the active search result's first PRD section, else the pinned
 * one, else the one at the top. The panes preview a chain as a hover does: the hovered node's, and
 * the active result's while nothing is hovered.
 *
 * Every pane is Effect UI (`spec.viewer.effect-ui.views`). The grid's `MeasureWires` is an Effect UI mount.
 *
 * A PRD that has no plan (the hosted build's) is given the `PrdOnly` layout: the reader then draws
 * the PRD pane alone, full width, with no top bar, spec or stacks pane, and the card beside it when
 * there is one (`spec.hosted-launch.workspace-screens`).
 */
export type ReaderLayout =
  | { readonly _tag: "Planned" }
  | { readonly _tag: "PrdOnly"; readonly maybeCard: Option.Option<View.Content<Message>> };

export const PLANNED: ReaderLayout = { _tag: "Planned" };
export const readerView = (
  h: Html.H<Message>,
  trace: Trace,
  model: Model,
  presence: string,
  layout: ReaderLayout = PLANNED,
  docLinks: Readonly<Record<string, DocLinkTarget>> = NO_RESOLVED,
  footer: View.Children<Message, never> = [],
  discussion: DiscussionView = NO_DISCUSSION_VIEW,
) =>
  Match.value(layout).pipe(
    Match.tagsExhaustive({
      Planned: () => plannedReaderView(h, trace, model, presence),
      PrdOnly: ({ maybeCard }) =>
        prdOnlyReaderView(h, trace, model, maybeCard, docLinks, footer, discussion),
    }),
  );

/** The room the card beside a PRD with no plan asks for; a window too narrow for both puts it under the PRD. */
const CARD_BASIS = "22rem";

/** The room the PRD asks for before the card moves under it. */
const PRD_BASIS = "24rem";

/**
 * A PRD with no plan: the PRD pane across the window, with the card beside it. There is no top
 * bar, no status line, no spec and no stacks, and nothing to measure.
 */
const prdOnlyReaderView = (
  h: Html.H<Message>,
  trace: Trace,
  model: Model,
  maybeCard: Option.Option<View.Content<Message>>,
  docLinks: Readonly<Record<string, DocLinkTarget>>,
  footer: View.Children<Message, never>,
  discussion: DiscussionView,
) => {
  const active = activeNodeOf(model.search);
  const maybeCurrent = currentOf(model.reader, searchedSectionOf(trace, previewedNodeOf(model)));
  const maybePassageButton = passageButtonOf(trace, model.maybeSelectedPassage);
  const prdColumn = h.div
    .attr("style", styleText({ flex: `1 1 ${PRD_BASIS}`, "min-width": "0" }))
    .children(
      prdPaneView(
        h,
        trace,
        maybeCurrent,
        model.reader.maybePinned,
        model.reader.isPrdCondensed,
        model.reader.prdOpened,
        copiedSectionOf(model.clipboard),
        copiedLinkOf(model.clipboard),
        "",
        resultsOf(model.search),
        active,
        model.reader.maybePassage,
        Option.match(maybePassageButton, {
          onNone: () => "",
          onSome: (button) => button.section,
        }),
        Option.exists(maybePassageButton, (button) => button.isOverLimit),
        roomReaders(model.presenceConnection),
        markedOf(trace, model),
        heldOf(trace, model),
        model.reader.maybeLinksOpen,
        model.reader.isLinksTransitive,
        docLinks,
        footer,
        notesFor(trace, model),
        model.openedNotes,
        discussion.threads,
        discussion.canComment,
      ),
    );
  // A comment thread opens in the detail panel, as a task does in the planned reader. The trail
  // outlives the screen, so only a reader with a discussion draws it, and only a trail of threads.
  const maybeDetail = Option.map(
    Option.all({
      threadsOf: discussion.maybeThreadsOf,
      trail: Option.filter(
        Option.liftPredicate(model.detail, Array.isReadonlyArrayNonEmpty),
        (trail) => Array.every(trail, isCommentNode),
      ),
    }),
    ({ threadsOf, trail }) =>
      detailView(
        h,
        trace,
        trail,
        model.widths,
        model.patches,
        model.sessions,
        model.diffStyle,
        { maybeCopied: Option.none(), trailPaths: [] },
        undefined,
        model.isCostOpen,
        notesFor(trace, model),
        threadsOf,
      ),
  );
  const maybeCardColumn = Option.map(maybeCard, (card) =>
    h.div
      .attr("data-reader-card", "")
      .attr("style", styleText({ flex: `0 1 ${CARD_BASIS}`, "min-width": "0" }))
      .children(card),
  );
  const columns = Array.flatten([
    [prdColumn],
    Option.toArray(maybeCardColumn),
    Option.toArray(maybeDetail),
  ]);
  return h.div
    .class("reader")
    .attr("data-reader", "")
    .attr("data-unplanned", "")
    .attr("data-columns", String(Array.length(columns)))
    .attr(
      "style",
      styleText({
        display: "flex",
        "flex-wrap": "wrap",
        gap: "14px",
        "min-height": "0",
        "min-width": "0",
      }),
    )
    .children(columns);
};

/**
 * The reader and the ledger: the outline on the left, then the document with the evidence beside
 * it. The ledger lies over the document and the evidence, which stay laid out and keep their
 * scroll under it, hidden and inert, so going back to the reader finds the place it left.
 */
const readingView = (
  h: Html.H<Message>,
  trace: Trace,
  model: Model,
  maybeCurrent: Option.Option<PrdSectionId>,
  prdPane: View.Content<Message>,
) => {
  const isLedger = model.layout === "ledger";
  return h.div
    .class("reading")
    .attr("data-reading", model.layout)
    .children(
      outlineView(h, trace, maybeCurrent, model.reader.outlineQuery),
      h.div.class("reading-stage").children(
        h.div
          .class("reading-doc")
          .attr("data-reading-doc", "")
          .attr("inert", isLedger ? "" : undefined)
          .attr("aria-hidden", isLedger ? "true" : undefined)
          .children(prdPane, evidenceView(h, trace, maybeCurrent)),
        isLedger &&
          ledgerView(
            h,
            trace,
            maybeCurrent,
            model.reader.ledgerFilter,
            model.reader.maybeLedgerRow,
          ),
      ),
    );
};

const plannedReaderView = (h: Html.H<Message>, trace: Trace, model: Model, presence: string) => {
  const copiedLink = copiedLinkOf(model.clipboard);
  const active = activeNodeOf(model.search);
  const results = resultsOf(model.search);
  const previewed = previewedNodeOf(model);
  const maybeCurrent = currentOf(model.reader, searchedSectionOf(trace, previewed));
  const maybePreview = Option.orElse(model.maybeHovered, () => previewed);
  // The pinned section's link up to its step: the pin's step is the link's first.
  const pinnedPath = Option.match(model.reader.maybePinned, {
    onNone: () => "",
    onSome: () => pathOfLink(Array.take(linkOf(model), 1)),
  });
  // The selection's button is given to the panes as plain values, so a pane that memoizes its
  // body is rebuilt when the button changes and not each time the selection grows.
  const maybePassageButton = passageButtonOf(trace, model.maybeSelectedPassage);
  const selectedSection: string = Option.match(maybePassageButton, {
    onNone: () => "",
    onSome: (button) => button.section,
  });
  const isSelectionOverLimit = Option.exists(maybePassageButton, (button) => button.isOverLimit);
  const maybeTaskChain = Option.flatMap(model.reader.maybeChained, (focus) =>
    taskChainOf(trace, focus, model.reader.chainOpened),
  );
  const notes = notesFor(trace, model);
  const prdPane = prdPaneView(
    h,
    trace,
    maybeCurrent,
    model.reader.maybePinned,
    model.reader.isPrdCondensed,
    model.reader.prdOpened,
    copiedSectionOf(model.clipboard),
    copiedLink,
    pinnedPath,
    results,
    active,
    model.reader.maybePassage,
    selectedSection,
    isSelectionOverLimit,
    roomReaders(model.presenceConnection),
    markedOf(trace, model),
    heldOf(trace, model),
    model.reader.maybeLinksOpen,
    model.reader.isLinksTransitive,
    NO_RESOLVED,
    [],
    notes,
    model.openedNotes,
  );
  return h.div
    .class("reader")
    .attr("data-reader", "")
    .attr("data-layout", model.layout)
    .attr(
      "style",
      styleText({
        display: "grid",
        flex: "1",
        "grid-template-columns": "minmax(0, 1fr)",
        "grid-template-rows": "auto minmax(0, 1fr)",
        "min-height": "0",
        "min-width": "0",
        overflow: "hidden",
      }),
    )
    .children(
      // The notice sits under the top bar, in the grid's first row.
      h.div(
        topBarView(h, trace, model, presence),
        Option.getOrUndefined(
          Option.map(model.maybeLinkNotice, (text) =>
            linkNoticeView(h, text, { onDismiss: Message.ClickedDismissLinkNotice() }),
          ),
        ),
      ),
      model.layout === "stacks"
        ? h.div
            .attr(
              "style",
              styleText({
                display: "grid",
                // The widths are what a person chose, and the columns hold them, side by side as
                // columns in a deck: a window too narrow for them scrolls the reader sideways, and
                // the room after the stacks pane is never less than TRAILING_ROOM, so its handle
                // never reaches the window's edge: scroll right and it can be dragged further.
                "--prd-width": `${model.widths.prd}px`,
                "--spec-width": `${model.widths.spec}px`,
                "--stacks-width": `${model.widths.stacks}px`,
                "grid-template-columns": `var(--prd-width) ${DIVIDER_WIDTH}px var(--spec-width) ${DIVIDER_WIDTH}px var(--stacks-width) ${STACKS_HANDLE_WIDTH}px minmax(${TRAILING_ROOM}px, 1fr)`,
                "grid-template-rows": "minmax(0, 1fr)",
                "min-height": "0",
                "overflow-x": "auto",
                "overflow-y": "hidden",
                "user-select": Resize.guards.Resizing(model.resize) ? "none" : "auto",
              }),
            )
            .class("reader-row")
            .attr("data-reader-grid", "")
            // What changes the layout without changing a size the mount's observers see: the
            // current section, whether the model chips wrap the rows, and the unfolded trunks.
            .attr(
              WIRES_ATTRIBUTE,
              wiresAttributeOf(
                maybeCurrent,
                model.isShowingModels,
                model.reader.unfolded,
                maybeTaskChain,
              ),
            )
            .onMount(MeasureWires())
            .children(
              prdPane,
              dividerView(h, "prd", model.widths),
              specPaneView(
                h,
                trace,
                maybeCurrent,
                model.reader,
                model.isShowingModels,
                maybePreview,
                results,
                active,
                copiedLink,
                selectedSection,
                isSelectionOverLimit,
                notes,
                model.openedNotes,
              ),
              dividerView(h, "spec", model.widths),
              stackChipsView(
                h,
                trace,
                maybeCurrent,
                model.isShowingModels,
                model.reader.unfolded,
                model.maybeMeasuredWires,
                Option.flatMap(Array.last(model.detail), planNodeOf),
                maybePreview,
                focusTaskOf(model),
                results,
                active,
                model.reader.maybeFocus,
                copiedLink,
                maybeTaskChain,
                notes,
              ),
              dividerView(h, "stacks", model.widths),
              wiresView(
                h,
                trace,
                maybeCurrent,
                model.maybeMeasuredWires,
                maybePreview,
                model.reader.unfolded,
                maybeTaskChain,
              ),
            )
        : readingView(h, trace, model, maybeCurrent, prdPane),
      Array.match(model.detail, {
        onEmpty: () => null,
        onNonEmpty: (trail) =>
          detailView(
            h,
            trace,
            trail,
            model.widths,
            model.patches,
            model.sessions,
            model.diffStyle,
            {
              maybeCopied: copiedLink,
              trailPaths: Array.map(trail, (_, index) => pathOfLink(trailLinkOf(model, index))),
            },
            Option.match(model.maybeHosted, {
              onNone: () => NO_APPROVALS,
              onSome: (hosted) => approvalsViewOf(h, hosted),
            }),
            model.isCostOpen,
            notes,
          ),
      }),
    );
};
