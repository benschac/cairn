import { Presence, PrdSectionId, SectionId, Session, Sha, TaskId, Trace } from "@prddd/contract";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

import { HostedMessage } from "./hosted/message.ts";
import { Density, DiffStyle, Layout, LedgerFilter, MenuPage, PrdReference } from "./model.ts";
import { DividerKey, Pane } from "./panes.ts";
import { Node } from "./trace.ts";
import { Url, UrlRequest } from "./url.ts";
import { Measured } from "./wires.ts";

export const Message = UiSchema.TaggedEnum({
  /** Back, Forward or a hash change moved the address: the link it holds opens. */
  ChangedUrl: { url: Url },
  /** A click on an anchor in the page, which the address subscription hands to the viewer. */
  ClickedLink: { request: UrlRequest },
  /** An address was written to the history, or the page was sent to one. */
  CompletedNavigation: {},
  /** What happened on a hosted screen. Only the hosted build's update reads one. */
  Hosted: { message: HostedMessage },
  /** The code view's "Back to the plan" button. */
  ClickedBackToPlan: {},
  /** One of the diff style toggle's two buttons. */
  ClickedDiffStyle: { style: DiffStyle },
  /** A tool turn's line in the session pane: opens it, or closes it again. */
  ClickedTurn: { id: Schema.String },
  /** An opened tool turn's "Show the rest" button: its input and output are shown whole. */
  ClickedMoreOfTurn: { id: Schema.String },
  /** A turn's button on a hunk's mark in the diff, which the diff mount draws and sends. */
  ClickedHunkMark: { id: Schema.String },
  /** A spec card's header: opens or closes that card alone. */
  ClickedCardHeader: { id: SectionId },
  /** One of the spec cards' density control's three buttons: it sets every card. */
  ClickedDensity: { density: Density },
  /** The PRD pane's "Collapse all" or "Expand all": hides or shows the prose of every section. */
  ClickedCondensePrd: {},
  /** A PRD section's heading: shows or hides that section's prose alone. */
  ClickedPrdHeading: { id: SectionId },
  /** The link notice's "Dismiss" button. */
  ClickedDismissLinkNotice: {},
  /** The detail panel's Close button: empties the trail. */
  ClickedCloseDetail: {},
  /** A task or spec section opened from inside the detail panel: added to the end of the trail. */
  ClickedDetailNode: { node: Node },
  /** A step of the trail: cuts it back to that step. */
  ClickedTrailStep: { index: Schema.Int },
  /** A PRD section a task traces to, in the detail panel: scrolls the PRD pane to its heading. */
  ClickedTraceSection: { id: PrdSectionId },
  /** The top bar's Reader, Ledger or View stacks button: lays the plan screen out that way. */
  ClickedLayout: { layout: Layout },
  /** A section in the outline: the PRD scrolls to it and it becomes the current section. */
  ClickedOutlineSection: { id: PrdSectionId },
  /** An arrow key on a section in the outline: focus moves to the section before or after it. */
  PressedOutlineArrow: { id: PrdSectionId, isDown: Schema.Boolean },
  /** The outline's find field changed: only the sections it matches are listed. */
  ChangedOutlineQuery: { query: Schema.String },
  /** One of the ledger's All, Open and Landed buttons. */
  ClickedLedgerFilter: { filter: LedgerFilter },
  /** A ledger row's title: opens its source requirement and evidence, or closes them. */
  ClickedLedgerRow: { key: Schema.String },
  /** A source requirement in an open ledger row: the reader opens at it. */
  ClickedLedgerRequirement: { id: PrdSectionId },
  /** The top bar's models and reasoning switch: shows or hides them everywhere. */
  ClickedModelsSwitch: {},
  /** The "Show resolved notes" switch: lists resolved notes too, or hides them again. */
  ClickedResolvedNotesSwitch: {},
  /** A note marker beside a heading or a card's header: opens its notes, or closes them again. */
  ClickedNoteMarker: { id: Schema.String },
  /** A note's link: opens the anchor the note is about. */
  ClickedNoteLink: { path: Schema.String },
  /** "Open code" on a task in the detail panel, or a commit listed there: the code view on that task. */
  ClickedOpenCode: { id: TaskId, maybeSha: Schema.Option(Sha) },
  /** A "Copy link" button: copies the link's path, with the page's origin in front. */
  ClickedCopyLink: { path: Schema.String },
  /** "Copy link to passage": opens the selected passage of the section as a step and copies its link. */
  ClickedCopyPassageLink: { section: SectionId },
  /** A PRD heading's section ID, small beside its title: copies the ID. */
  ClickedSectionId: { id: PrdSectionId },
  /** The status line under a PRD heading: pins that section, or unpins it when it is the pinned one. */
  ClickedStatusLine: { id: PrdSectionId },
  /** A list item's annotation: pins the item, or unpins it when it is the pinned one. */
  ClickedItemAnnotation: { id: PrdSectionId },
  /** A PRD section or item named by a spec card's `Implements` chip: scrolls the PRD pane to it and marks it. */
  ClickedImplementsChip: { id: PrdSectionId },
  /**
   * A PRD section, list item or statement ID shown as a button in a spec section's text or a
   * task's done-when list: scrolls the PRD pane to it and marks it. The pin and the panel stay.
   */
  ClickedPrdReference: { id: PrdReference },
  /** The links part of a heading's status line or an item's annotation: opens that section's list, or closes it. */
  ClickedLinks: { id: PrdSectionId },
  /** A section or item in an open list: scrolls the PRD pane to it and marks it, as a spec card's chip does. */
  ClickedLinkedSection: { id: PrdSectionId },
  /** The open list's "Everything before and after" switch. */
  ClickedLinksTransitiveSwitch: {},
  /** The toolbar search box, which is the command menu's trigger. */
  ClickedMenuTrigger: {},
  /** A result in the command menu: it becomes the active result and runs. */
  ClickedMenuResult: { index: Schema.Int },
  /** The dimmed window behind the command menu. */
  ClickedMenuBackdrop: {},
  /** A stack's segment: unfolds its finished trunk, or folds it again. Only the window keeps it. */
  ClickedSegment: { root: TaskId },
  /** A task row's estimate: opens the task's detail with its usage and cost block expanded. */
  ClickedCostEstimate: { id: TaskId },
  /** The detail panel's `Usage and cost` header: expands or folds the block. */
  ClickedUsageBlock: {},
  /** A spec card's cost disclosure: lists the tasks and sessions behind the card's total, or folds it. */
  ClickedCardCost: { id: SectionId },
  /** A task row in a spec card: opens the task's detail. */
  ClickedTask: { id: TaskId },
  /** A chip in the stacks pane, or a task in its chain: opens the task's detail and shows its chain. */
  ClickedChip: { id: TaskId },
  /** A run of finished tasks in the chain: opens it, or folds it again. Only the window keeps it. */
  ClickedChainRun: { first: TaskId },
  /** The chain's "All stacks" button: the stacks pane shows every stack again. */
  ClickedAllStacks: {},
  /** A commit in the code view's tree. */
  ClickedTreeCommit: { sha: Sha },
  /** A file in the code view's tree. */
  ClickedTreeFile: { path: Schema.String },
  /** A task in the code view's tree. */
  ClickedTreeTask: { id: TaskId },
  /** The command menu's query changed. */
  ChangedMenuQuery: { query: Schema.String },
  /** A command that opens a page of the menu of its own. */
  OpenedMenuPage: { page: MenuPage },
  /** The selection left the passage it was in, or has no text. */
  ClearedPassageSelection: {},
  /** The diff's line selection was cleared. */
  ClearedDiffLines: {},
  /** The presence socket closed or failed. */
  ClosedPresence: {},
  /** The clipboard took the section's ID, or refused it. */
  CompletedCopySectionId: { id: PrdSectionId, request: Schema.Int, isCopied: Schema.Boolean },
  /** The clipboard took the link, or refused it. */
  CompletedCopyLink: { path: Schema.String, request: Schema.Int, isCopied: Schema.Boolean },
  CompletedFocusDetailHeading: {},
  CompletedScrollPrdSection: {},
  CompletedFocusOutlineEntry: {},
  CompletedFocusMenuInput: {},
  CompletedFocusMenuReturn: {},
  CompletedScrollMenuResult: {},
  /** The reader's panes were scrolled to what a selected search result points at. */
  CompletedScrollSearchTargets: {},
  /** The panes were scrolled to the steps a link opened. */
  CompletedScrollLinkTargets: {},
  /**
   * The stacks pane was scrolled to the base branch bar at its bottom, and the chart measured: the
   * width that lays every level out in one row. None when it could not be read.
   */
  CompletedScrollStacks: { maybeChartWidth: Schema.Option(Schema.Finite) },
  /** The diff mount parsed the patch and drew it, or put the reason it could not in the pane. */
  CompletedRenderDiff: {},
  /** The diagram mount drew the diagram, or put the reason it could not in the pane. */
  CompletedDrawDiagram: {},
  HoveredNode: { node: Node },
  LeftNode: {},
  /** The reader's mount measured every `data-wire` element and the three panes, in window coordinates. */
  MeasuredWires: { measured: Measured },
  /** Escape went down on the page and nothing handled it first. */
  PressedEscape: {},
  /**
   * The command menu's shortcut, or `/` outside a text field: opens the menu or closes it. It holds
   * the ID of the element that had focus, which the menu gives focus back to.
   */
  PressedMenuShortcut: { maybeReturnFocus: Schema.Option(Schema.String) },
  /** In the menu's input: down to the next result, wrapping at the end. */
  PressedMenuArrowDown: {},
  /** In the menu's input: up to the previous result, wrapping at the start. */
  PressedMenuArrowUp: {},
  /** In the menu's input: runs the active result. */
  PressedMenuEnter: {},
  /** In the menu's input: back one page, or closes the menu from the first. */
  PressedMenuEscape: {},
  /** In the menu's input, with an empty query: back to the first page. */
  PressedMenuBackspace: {},
  /** In the menu's input: Tab, which stays where it is. */
  PressedMenuTab: {},
  /** The pointer moved onto a result of the menu: it becomes the active result. */
  HoveredMenuResult: { index: Schema.Int },
  /** Focus left the menu's input while the menu is open: it goes back, so Tab and keys stay in the dialog. */
  BlurredMenuInput: {},
  /** The menu's "Fold finished trunks" and "Unfold finished trunks": every stack's finished trunk folds or opens. */
  ClickedFoldTrunks: {},
  ClickedUnfoldTrunks: {},
  /** An arrow key went down on a focused divider. */
  PressedArrowOnDivider: { key: DividerKey, pane: Pane },
  /** The primary button or a touch went down on a divider. */
  PressedDivider: {
    maybeWidth: Schema.Option(Schema.Finite), // the pane as rendered; none when it could not be read
    pane: Pane,
    pointerId: Schema.Int,
    x: Schema.Finite,
  },
  /** A pointer moved anywhere on the page while a divider was being dragged, with the buttons it held. */
  MovedResizePointer: { buttons: Schema.Int, pointerId: Schema.Int, x: Schema.Finite },
  /** A pointer went up or was cancelled anywhere on the page while a divider was being dragged. */
  ReleasedResizePointer: { pointerId: Schema.Int },
  /** The presence socket opened. */
  OpenedPresence: {},
  /** A patch route's text, or why it could not be fetched. */
  ReceivedPatch: { path: Schema.String, result: Schema.Result(Schema.String, Schema.String) },
  /** A session route's `Session`, or why it could not be fetched. */
  ReceivedSession: {
    id: Schema.String,
    result: Schema.Result(Schema.toType(Session), Schema.String),
  },
  ReceivedPresence: { presence: Presence },
  /** Text was selected inside one section's passage: the section and the quote, as a link holds it. */
  SelectedPassage: { section: SectionId, quote: Schema.String },
  /**
   * The diff mount's line selection: the lines of one of the diff's files, on one side. In an older
   * occurrence of a file a whole task's diff shows twice, `maybeHead` is the commit whose patch
   * holds it; in the newest it is none.
   */
  SelectedDiffLines: {
    end: Schema.Int,
    maybeHead: Schema.Option(Sha),
    path: Schema.String,
    side: Schema.Literals(["new", "old"]),
    start: Schema.Int,
  },
  /** The section at the top of the PRD pane changed. */
  ScrolledPrd: { id: PrdSectionId },
  SettledLoadTrace: { result: Schema.Result(Schema.toType(Trace), Schema.String) },
});
export type Message = typeof Message.Type;

/** A hosted screen's fact, as the viewer's Message that carries it. */
export const hostedMessage = (message: HostedMessage): Message => Message.Hosted({ message });
