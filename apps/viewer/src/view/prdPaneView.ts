import {
  NoteId,
  PrdSectionId,
  type PassageStep,
  type SectionId,
  type SectionStatus,
  type StatementId,
  type Trace,
  type TraceSection,
} from "@prddd/contract";
import type { ThreadView } from "@prddd/contract/hosted";
import { Mount as UiMount, type View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import {
  Array,
  Cause,
  Effect,
  Match,
  MutableRef,
  Option,
  Predicate,
  Queue,
  Record,
  Schema,
  Stream,
  String,
} from "effect";

import { onAnimationFrame } from "../animation-frame.ts";
import { diagramView } from "../diagram.ts";
import { styleText } from "../effect-ui/attributes.ts";
import { memoView } from "../effect-ui/memo.ts";
import { linkedMarksOf, pathOfLink, sectionPathOf, type PassageButton } from "../links.ts";
import { Message } from "../message.ts";
import {
  documentOf,
  renderSection,
  renderSectionTitle,
  type MarkdownDocument,
  type Marks,
  type Rendered,
  type SectionHooks,
  type ThreadedRange,
} from "../markdown.ts";
import { nodeSearchOf, type NodeSearch } from "../highlight.ts";
import { DocLinkTarget, NO_RESOLVED } from "../hosted/docLinks.ts";
import {
  DiscussionMessage,
  NO_THREAD_LIST,
  threadsOn,
  threadsOutside,
} from "../hosted/discussion.ts";
import { discussionMessage } from "../hosted/discussionUpdate.ts";
import { threadMarksOf } from "../hosted/threadMarks.ts";
import { docLinkView } from "../hosted/view/backlinksView.ts";
import type { Range } from "../range.ts";
import {
  coverageOf,
  countsOf,
  isOpenPrdSection,
  linksFor,
  linksTextOf,
  planCountsOf,
  sectionAtTop,
  statusWordOf,
  type Counts,
  type Folded,
  type SectionTop,
} from "../reader.ts";
import type { SectionReader } from "../readers.ts";
import { blockKeyFor, marksOf, type SearchResult } from "../search.ts";
import { PASSAGE_ATTRIBUTE } from "../subscription/selection.ts";
import { sectionStatusOf, type Node } from "../trace.ts";
import { disclosureView } from "../effect-ui/controls.ts";
import { dotView } from "../ui/marks.ts";
import { prdKey } from "../wires.ts";
import { withHover } from "./wiresView.ts";
import { NO_NOTES, atSection, orphans, type Notes } from "../notes.ts";
import { copyButtonView, copyPassageView, passageButtonFor } from "./copyLinkView.ts";
import { linksView } from "./linksView.ts";
import { fieldView, matchView, withSearched } from "./nodeView.ts";
import { notePanelView, noteMarkerView } from "./noteView.ts";

/** How far below the pane's top the line is that decides which section is being read. */
export const TOP_LINE = 140;

/** The document's own title carries this, so the pane's tracking leaves it out. */
const TITLE_ATTRIBUTE = "data-title";

const HEADINGS = `[data-section]:not([${TITLE_ATTRIBUTE}])`;

const decodePrdSectionId = Schema.decodeUnknownOption(PrdSectionId);
const isPrdSection = Schema.is(PrdSectionId);

/** The top edge of each PRD section's heading in the pane, in document order. */
const topsOf = (pane: Element): ReadonlyArray<SectionTop> =>
  Array.getSomes(
    Array.map(Array.fromIterable(pane.querySelectorAll(HEADINGS)), (heading) =>
      Option.map(
        Option.flatMap(Option.fromNullOr(heading.getAttribute("data-section")), decodePrdSectionId),
        (id) => ({ id, top: heading.getBoundingClientRect().top }),
      ),
    ),
  );

/** The section at the top of the pane: the last heading at or above the line, or the first. */
const topSectionOf = (pane: Element): Option.Option<PrdSectionId> =>
  sectionAtTop(topsOf(pane), pane.getBoundingClientRect().top + TOP_LINE);

type PrdMessage = typeof Message.cases.ScrolledPrd.Type;

/**
 * Reports the section at the top of the pane once it mounts and then whenever it changes. A
 * scroll or a resize of the content asks for a look, and the look happens at most once per
 * animation frame; the answer is sent only when it differs from the last one sent. The listener,
 * the observer and a pending frame are released when the pane goes.
 */
const trackScroll = (element: Element, queue: Queue.Queue<PrdMessage, Cause.Done>) =>
  Effect.gen(function* () {
    const sent = MutableRef.make(Option.none<PrdSectionId>());
    const report = () =>
      Option.match(
        Option.filter(topSectionOf(element), (id) => !Option.contains(MutableRef.get(sent), id)),
        {
          onNone: () => undefined,
          onSome: (id) => {
            MutableRef.set(sent, Option.some(id));
            Queue.offerUnsafe(queue, Message.ScrolledPrd({ id }));
          },
        },
      );
    const schedule = yield* onAnimationFrame(report);
    yield* Effect.acquireRelease(
      Effect.sync(() => element.addEventListener("scroll", schedule)),
      () => Effect.sync(() => element.removeEventListener("scroll", schedule)),
    );
    // Environments without ResizeObserver (jsdom) look at the scroll alone.
    if (Predicate.hasProperty(globalThis, "ResizeObserver")) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const observer = new ResizeObserver(schedule);
          Option.map(Option.fromNullOr(element.firstElementChild), (content) =>
            observer.observe(content),
          );
          return observer;
        }),
        (observer) => Effect.sync(() => observer.disconnect()),
      );
    }
    yield* Effect.sync(report);
  });

/**
 * Follows the section at the top of the PRD pane: it sends `ScrolledPrd` once when it mounts and
 * then each time the answer changes. Nothing in the model changes on a scroll but that.
 */
export const TrackPrdScroll = UiMount.makeStream(
  "TrackPrdScroll",
  { args: {} },
  (element: HTMLElement) => Stream.callback<PrdMessage>((queue) => trackScroll(element, queue)),
);

/** `3 spec · 5/12 tasks`. */
const itemCountsText = (counts: Counts): string =>
  `${counts.specs} spec · ${counts.done}/${counts.tasks} tasks`;

/** `in progress · 3 spec · 5/12 tasks`. */
export const statusLineText = (status: SectionStatus, counts: Counts): string =>
  `${statusWordOf(status)} · ${itemCountsText(counts)}`;

/**
 * What the markdown of the document is rendered with: the parsed document, and the stretches a
 * search matched and a link's passage covers.
 */
interface Markup {
  readonly document: MarkdownDocument;
  readonly linked: Record.ReadonlyRecord<string, ReadonlyArray<Range>>;
  readonly marks: Marks;
  /** What a list item's annotation and attributes read: the trace, the pin and the copied ID. */
  readonly trace: Trace;
  readonly maybeCurrent: Option.Option<PrdSectionId>;
  readonly maybePinned: Option.Option<PrdSectionId>;
  readonly maybeCopied: Option.Option<PrdSectionId>;
  /** The IDs of the sections, items and statements marked: the one a PRD ID or a spec card's chip named, the statement a link opened, and the items a hovered task builds. */
  readonly marked: ReadonlyArray<string>;
  /** The sections shown open because they hold what is marked or linked, even in a condensed PRD. */
  readonly held: ReadonlyArray<string>;
  /** The path last copied, which a statement's ID button reads "copied" for. */
  readonly maybeCopiedLink: Option.Option<string>;
  /** The statements of the document, by the line their list item starts on. */
  readonly statements: Record.ReadonlyRecord<string, StatementId>;
  /** The section or item whose list of links is open, and whether it shows everything before and after. */
  readonly maybeLinksOpen: Option.Option<PrdSectionId>;
  readonly isLinksTransitive: boolean;
  /** What each `doc:` link of a hosted PRD resolved to, by href. */
  readonly docLinks: Readonly<Record<string, DocLinkTarget>>;
  /** The notes shown, and the markers opened by the ID of the heading they sit beside. */
  readonly notes: Notes;
  readonly openedNotes: Record.ReadonlyRecord<string, boolean>;
  /** Whether the person may start a thread: signed in, with comment access. */
  readonly canComment: boolean;
  /** The comment threads of the PRD, and the stretches of the text they are about. */
  readonly threaded: Record.ReadonlyRecord<string, ReadonlyArray<ThreadedRange>>;
  readonly threads: ReadonlyArray<ThreadView>;
}

/** The list of notes whose anchor points nowhere the trace has: it is opened by this ID, at the head of the document. */
const ORPHANS = "orphans";

const NO_OPENED: Record.ReadonlyRecord<string, boolean> = {};

/** The marker of the notes that have no place, and the list it opens. */
const orphanNotesView = (h: Html.H<Message>, markup: Markup) => {
  const lost = orphans(markup.notes);
  return Array.isReadonlyArrayEmpty(lost)
    ? null
    : h.div
        .class("note-orphans")
        .attr("data-note-orphans", "")
        .children(
          noteMarkerView(h, ORPHANS, lost, markup.openedNotes),
          notePanelView(h, ORPHANS, lost, markup.openedNotes),
        );
};

/** The marker of the notes beside a heading. */
const headingNotesView = (h: Html.H<Message>, markup: Markup, id: string) =>
  noteMarkerView(h, id, atSection(markup.notes, id), markup.openedNotes);

/** The notes of an opened marker, under the heading. */
const headingNotePanelView = (h: Html.H<Message>, markup: Markup, id: string) =>
  notePanelView(h, id, atSection(markup.notes, id), markup.openedNotes);

/**
 * The links part of a status line or an annotation: `needs 3 · needed by 1 · 2 ready`, a button
 * of its own that opens the list under it and does not pin.
 */
const linksButtonView = (h: Html.H<Message>, markup: Markup, id: PrdSectionId, className: string) =>
  h.button
    .attr("type", "button")
    .class(className)
    .attr("data-links-button", id)
    .attr("aria-expanded", `${Option.contains(markup.maybeLinksOpen, id)}`)
    .on("click", Message.ClickedLinks({ id }))
    .children(linksTextOf(linksFor(markup.trace, id, false)));

/** The list of links, while it is the one open. */
const openLinksView = (h: Html.H<Message>, markup: Markup, id: PrdSectionId) =>
  Option.contains(markup.maybeLinksOpen, id)
    ? [linksView(h, markup.trace, id, markup.isLinksTransitive)]
    : [];

/** The item's ID, small after its text; it shows on hover and on focus within the item and copies on click. */
const itemIdView = (h: Html.H<Message>, id: PrdSectionId, isCopied: boolean) =>
  h.button
    .attr("type", "button")
    .class("prd-id item-id")
    .attr("data-item-id", id)
    .attr("aria-label", `Copy the item ID ${id}`)
    .attr("title", "Copy the item ID")
    .on("click", Message.ClickedSectionId({ id }))
    .children(isCopied ? "copied" : id);

/**
 * The end of a list item: its annotation, a button that pins the item and shows its status and
 * `1 spec · 2/7 tasks`, or `nothing maps to this`; then its ID. Hovering the annotation lights the
 * item's chain.
 */
const itemAnnotationView = (h: Html.H<Message>, markup: Markup, id: SectionId): Rendered<Message> =>
  Array.flatMap(Array.fromOption(Option.liftPredicate(id, isPrdSection)), (prd) => {
    const counts = countsOf(markup.trace, prd);
    return Array.appendAll(
      [
        withHover(
          h.button
            .attr("type", "button")
            .class("btn item-note")
            .attr("data-item-annotation", prd)
            .attr("aria-pressed", `${Option.contains(markup.maybePinned, prd)}`)
            .on("click", Message.ClickedItemAnnotation({ id: prd })),
          { id: prd, kind: "section" },
        ).children(
          Option.getOrUndefined(
            Option.map(sectionStatusOf(markup.trace, prd), (status) => dotView(h, status)),
          ),
          counts.specs === 0 && counts.tasks === 0
            ? "nothing maps to this"
            : itemCountsText(counts),
        ),
        linksButtonView(h, markup, prd, "btn links-button item-links"),
        itemIdView(h, prd, Option.contains(markup.maybeCopied, prd)),
      ],
      openLinksView(h, markup, prd),
    );
  });

/** A statement's ID, small after its text; it shows on hover and on focus within the statement and copies the statement's link on click. */
const statementIdView = (
  h: Html.H<Message>,
  markup: Markup,
  id: StatementId,
): Rendered<Message> => {
  const path = pathOfLink([{ id, kind: "statement" }]);
  return [
    h.button
      .attr("type", "button")
      .class("prd-id statement-id")
      .attr("data-statement-id", id)
      .attr("aria-label", `Copy the link to the statement ${id}`)
      .attr("title", "Copy the statement's link")
      .on("click", Message.ClickedCopyLink({ path }))
      .children(Option.contains(markup.maybeCopiedLink, path) ? "copied" : id),
  ];
};

const hooksOf = (h: Html.H<Message>, markup: Markup): SectionHooks<Message> => ({
  blockAttributesOf: (offset: number) => ({ "data-block": blockKeyFor("prd", offset) }),
  diagramView: (source, key) => diagramView(h, source, key),
  // Only a readable target is an anchor; an unavailable one leaves its text, and a thread's mark in it, interactive.
  docLink: (href, textOf) =>
    Option.map(Record.get(markup.docLinks, href), (target) =>
      docLinkView(h, target, textOf(DocLinkTarget.guards.Readable(target))),
    ),
  itemAnnotation: (id) => itemAnnotationView(h, markup, id),
  itemAttributesOf: (id) => ({
    "data-current": Option.exists(markup.maybeCurrent, (current) => String.Equivalence(current, id))
      ? ""
      : undefined,
    "data-marked": Array.contains(markup.marked, id) ? "" : undefined,
  }),
  linked: markup.linked,
  marks: markup.marks,
  markView: (text: string) => matchView(h, text),
  statementAnnotation: (id) => statementIdView(h, markup, id),
  statementAt: (line) => Record.get(markup.statements, `${line}`),
  statementAttributesOf: (id) => ({
    "data-marked": Array.contains(markup.marked, id) ? "" : undefined,
  }),
  threaded: markup.threaded,
  // A mark, not a button, as the passage may hold a link: it takes focus, and Enter or Space opens it.
  // Inside a link it is only the underline, so the link alone is a control there; the heading's
  // thread button opens the thread.
  threadMark: (root, shown, isInLink) => [
    isInLink
      ? h.mark.class("thread-mark").attr("data-thread", root).children(shown)
      : h.mark
          .class("thread-mark")
          .attr("data-thread", root)
          .attr("role", "button")
          .attr("tabindex", "0")
          .on(
            "click",
            discussionMessage(DiscussionMessage.ClickedThread({ thread: NoteId.make(root) })),
          )
          .on(
            "keydown",
            ({ key }) =>
              Array.contains(["Enter", " "], key)
                ? discussionMessage(DiscussionMessage.ClickedThread({ thread: NoteId.make(root) }))
                : undefined,
            { preventDefault: true },
          )
          .children(shown),
  ],
});

/** A section's own markdown. */
const proseView = (h: Html.H<Message>, markup: Markup, id: SectionId) =>
  renderSection(markup.document, id, h, hooksOf(h, markup));

/** A section's title as markdown renders it, or the title's plain text when the document has none. */
const titleContentOf = (h: Html.H<Message>, markup: Markup, section: TraceSection) => {
  const rendered = renderSectionTitle(markup.document, section.id, h, hooksOf(h, markup));
  return Array.isReadonlyArrayEmpty(rendered) ? [section.title] : rendered;
};

/**
 * One thread of a section, as a button that opens it in the detail panel. It is one thread, so it
 * names who started it rather than a number a reader would take for a count of threads.
 */
const threadButtonView = (h: Html.H<Message>, thread: ThreadView) =>
  h.button
    .key(thread.root)
    .attr("type", "button")
    .class("btn thread-button")
    .attr("data-thread-open", thread.root)
    .attr("data-thread-state", thread.status)
    .attr("data-thread-changed", thread.anchorState.state === "changed" ? "" : undefined)
    .attr(
      "aria-label",
      `Open the comment thread by ${Array.headNonEmpty(thread.comments).author.name}, ${thread.status}${
        thread.anchorState.state === "changed" ? ", its text has changed" : ""
      }`,
    )
    .on("click", discussionMessage(DiscussionMessage.ClickedThread({ thread: thread.root })))
    .children(`◆ ${Array.headNonEmpty(thread.comments).author.name}`);

/**
 * What a heading offers for comments: a button for each thread about it, and, to a person who may
 * comment, "Comment" for the section and "Comment on selection" for the passage selected in it.
 */
const commentsRowView = (
  h: Html.H<Message>,
  markup: Markup,
  threads: ReadonlyArray<ThreadView>,
  maybeSection: Option.Option<SectionId>,
  maybePassageButton: Option.Option<PassageButton>,
) =>
  Array.isReadonlyArrayEmpty(threads) && !markup.canComment
    ? null
    : h.div
        .class("prd-comments")
        .attr(
          "data-prd-comments",
          Option.getOrElse(maybeSection, () => ""),
        )
        .children(
          Array.map(threads, (thread) => threadButtonView(h, thread)),
          markup.canComment
            ? Array.flatMap(Array.fromOption(maybeSection), (section) =>
                Array.prependAll(
                  Array.flatMap(
                    Array.fromOption(
                      Option.filter(
                        maybePassageButton,
                        (button) => !button.isOverLimit && button.section === section,
                      ),
                    ),
                    () => [
                      h.button
                        .attr("type", "button")
                        .class("btn")
                        .attr("data-comment-passage", section)
                        .on(
                          "click",
                          discussionMessage(DiscussionMessage.ClickedCommentOnPassage({ section })),
                        )
                        .children("Comment on selection"),
                    ],
                  ),
                  [
                    h.button
                      .attr("type", "button")
                      .class("btn")
                      .attr("data-comment-section", section)
                      .on(
                        "click",
                        discussionMessage(DiscussionMessage.ClickedCommentOnSection({ section })),
                      )
                      .children("Comment"),
                  ],
                ),
              )
            : [],
        );

/**
 * A coverage note as text, or the status line as a button that pins the section. The pinned
 * section's row also copies the link up to its step.
 */
const statusLineView = (
  h: Html.H<Message>,
  markup: Markup,
  id: PrdSectionId,
  status: SectionStatus,
  isPinned: boolean,
  pinnedPath: string,
  maybeCopiedLink: Option.Option<string>,
  maybePassageButton: Option.Option<PassageButton>,
) =>
  Option.match(coverageOf(status), {
    onNone: () =>
      Array.appendAll(
        [
          h.div.class("prd-pinrow").children(
            h.button
              .attr("type", "button")
              .class("btn")
              .attr("data-status-line", id)
              .attr("aria-pressed", `${isPinned}`)
              .on("click", Message.ClickedStatusLine({ id }))
              .children(dotView(h, status), statusLineText(status, countsOf(markup.trace, id))),
            linksButtonView(h, markup, id, "btn links-button"),
            // The pinned section's link, up to its step: the passage when one replaced the section.
            isPinned && copyButtonView(h, maybeCopiedLink, pinnedPath, "Copy link"),
            Option.getOrUndefined(
              Option.map(maybePassageButton, (button) => copyPassageView(h, button)),
            ),
          ),
        ],
        openLinksView(h, markup, id),
      ),
    onSome: (note) => {
      const covered = h.p.class("prd-covnote").attr("data-coverage", status).children(note);
      // A selection in a section with a coverage note puts its button in a row under the note.
      return [
        Option.match(maybePassageButton, {
          onNone: () => covered,
          onSome: (button) =>
            h.div.class("prd-pinrow").children(covered, copyPassageView(h, button)),
        }),
      ];
    },
  });

/** The section's ID, small beside its title; it reads "copied" once the clipboard took it. */
const idButtonView = (
  h: Html.H<Message>,
  id: PrdSectionId,
  isCopied: boolean,
  search: NodeSearch,
) =>
  h.button
    .attr("type", "button")
    .class("prd-id")
    .attr("data-section-id", id)
    .attr("aria-label", `Copy the section ID ${id}`)
    .attr("title", "Copy the section ID")
    .on("click", Message.ClickedSectionId({ id }))
    .children(isCopied ? "copied" : fieldView(h, search, "id", id));

/**
 * A chip for each other participant reading the section, beside its heading: their label, as the
 * top bar's "Here now" has it. Two readers on one section show two chips; nobody shows none.
 */
const readersView = (
  h: Html.H<Message>,
  id: PrdSectionId,
  everyone: ReadonlyArray<SectionReader>,
) => {
  const readers = Array.filter(everyone, (reader) => reader.section === id);
  return Array.match(readers, {
    onEmpty: () => [],
    onNonEmpty: (present) => [
      h.span
        .attr("data-readers", id)
        .attr("style", styleText({ display: "inline-flex", gap: "4px", "margin-left": "8px" }))
        .children(
          Array.map(present, (reader) =>
            h.span
              .class("chip")
              .attr("data-reading", reader.id)
              .attr("title", `${reader.label} is reading this section`)
              .children(reader.label),
          ),
        ),
    ],
  });
};

/** What follows a heading: the section's ID, its Copy link button and the other readers. */
const identityViews = (
  h: Html.H<Message>,
  id: PrdSectionId & SectionId,
  isCopied: boolean,
  maybeCopiedLink: Option.Option<string>,
  search: NodeSearch,
  readers: ReadonlyArray<SectionReader>,
) =>
  Array.appendAll(
    [
      idButtonView(h, id, isCopied, search),
      copyButtonView(h, maybeCopiedLink, sectionPathOf(id), "Copy link"),
    ],
    readersView(h, id, readers),
  );

/** Any heading builder: a union of the five tags would lose the requirements of what is built on it. */
type HeadingBuilder = Html.Element<Message, never, Html.EventsOf<"h2">, HTMLHeadingElement>;

const headingTagOf = (level: number, h: Html.H<Message>): HeadingBuilder =>
  Match.value(level).pipe(
    Match.when(2, () => h.h2),
    Match.when(3, () => h.h3),
    Match.when(4, () => h.h4),
    Match.when(5, () => h.h5),
    Match.orElse(() => h.h6),
  );

/** Folds every section to its heading, or unfolds them all. */
const condenseButtonView = (h: Html.H<Message>, isPrdCondensed: boolean) =>
  h.button
    .attr("type", "button")
    .class("btn prd-condense")
    .attr("data-prd-condense", "")
    .on("click", Message.ClickedCondensePrd())
    .children(isPrdCondensed ? "Expand all" : "Collapse all");

/**
 * The progress meter and done count at the bottom of the document head, and the fold control. A
 * PRD with no tasks (a hosted one with no plan) has no progress to show, so only the fold control stays.
 */
const progressView = (h: Html.H<Message>, trace: Trace, folded: Folded) => {
  const counts = planCountsOf(trace);
  const percent = counts.tasks === 0 ? 0 : (counts.done * 100) / counts.tasks;
  return h.div.class("prd-prog").children(
    counts.tasks === 0
      ? null
      : [
          h.div
            .class("meter")
            .attr("role", "meter")
            .attr("aria-label", "Tasks done")
            .attr("aria-valuemin", "0")
            .attr("aria-valuemax", `${counts.tasks}`)
            .attr("aria-valuenow", `${counts.done}`)
            .children(h.div.attr("style", styleText({ width: `${percent}%` }))),
          h.span
            .attr("data-plan-count", "")
            .children(`${counts.done} of ${counts.tasks} tasks done`),
        ],
    condenseButtonView(h, folded.isPrdCondensed),
  );
};

/** The document head: source path, title, intro prose and plan progress with a meter. */
const headerView = (
  h: Html.H<Message>,
  trace: Trace,
  markup: Markup,
  maybeTitle: Option.Option<TraceSection>,
  maybeCopied: Option.Option<PrdSectionId>,
  maybeCopiedLink: Option.Option<string>,
  folded: Folded,
  searchOf: (sectionId: SectionId) => NodeSearch,
  readers: ReadonlyArray<SectionReader>,
  maybePassageButton: Option.Option<PassageButton>,
) =>
  h.div
    .class("prd-head")
    .attr("data-prd-header", "")
    .children(
      Option.match(maybeTitle, {
        onNone: () => [
          h.div.class("prd-crumb").children(".cairn/prd.md"),
          h.div
            .class("prd-doc-title")
            .children(
              h.h2.class("prd-doc-heading").attr("data-prd-title", "").children(trace.feature),
            ),
          orphanNotesView(h, markup),
          progressView(h, trace, folded),
        ],
        onSome: (section) => [
          h.div.class("prd-crumb").children(".cairn/prd.md"),
          withSearched(
            h.header
              .class("prd-doc-title")
              .id(section.id)
              .attr("data-section", section.id)
              .attr(TITLE_ATTRIBUTE, ""),
            searchOf(section.id),
          ).children(
            h.h2
              .class("prd-doc-heading")
              .attr("data-prd-title", "")
              .children(titleContentOf(h, markup, section)),
            Array.flatMap(Array.fromOption(Option.liftPredicate(section.id, isPrdSection)), (id) =>
              identityViews(
                h,
                id,
                Option.contains(maybeCopied, id),
                maybeCopiedLink,
                searchOf(id),
                readers,
              ),
            ),
            headingNotesView(h, markup, section.id),
          ),
          headingNotePanelView(h, markup, section.id),
          orphanNotesView(h, markup),
          commentsRowView(
            h,
            markup,
            Array.appendAll(
              threadsOn(markup.threads, section.id, "prd"),
              threadsOutside(
                markup.threads,
                Array.map(trace.prd.sections, (each) => each.id),
                "prd",
              ),
            ),
            Option.some(section.id),
            maybePassageButton,
          ),
          h.div
            .class("prose")
            .attr(PASSAGE_ATTRIBUTE, section.id)
            .children(proseView(h, markup, section.id)),
          progressView(h, trace, folded),
        ],
      }),
    );

/**
 * One PRD section below the title: a monospace header, status line or coverage note, and prose.
 * The arrow before the title is a disclosure button: a closed section shows its header alone.
 */
const sectionView = (
  h: Html.H<Message>,
  trace: Trace,
  markup: Markup,
  section: TraceSection,
  maybeCurrent: Option.Option<PrdSectionId>,
  maybePinned: Option.Option<PrdSectionId>,
  pinnedPath: string,
  maybeCopied: Option.Option<PrdSectionId>,
  maybeCopiedLink: Option.Option<string>,
  maybePassageButton: Option.Option<PassageButton>,
  folded: Folded,
  searchOf: (sectionId: SectionId) => NodeSearch,
  readers: ReadonlyArray<SectionReader>,
) => {
  const maybeId = Option.liftPredicate(section.id, isPrdSection);
  const headingTag = headingTagOf(section.level, h);
  const isCurrent = Option.exists(maybeCurrent, (current) =>
    String.Equivalence(current, section.id),
  );
  const search = searchOf(section.id);
  // A section holding the active result's matched prose is shown open for as long as it is active.
  const isOpen =
    isOpenPrdSection(folded, section.id) ||
    Array.contains(markup.held, section.id) ||
    (search.isActive && Option.exists(search.maybeMatch, (match) => match.field === "prose"));
  return disclosureView(h, {
    id: `prd-section-${section.id}`,
    isOpen,
    onToggle: () => Message.ClickedPrdHeading({ id: section.id }),
    view: ({ button, panel }) =>
      h.section
        .class("prd-sec")
        .attr("data-depth", `${section.level}`)
        .attr("data-open", `${isOpen}`)
        .attr("data-prd-sec", section.id)
        .children(
          withSearched(
            h.header
              .class("prd-sec-head")
              .id(section.id)
              .attr("data-section", section.id)
              .attr("data-current", isCurrent ? "" : undefined)
              .attr("data-marked", Array.contains(markup.marked, section.id) ? "" : undefined)
              .attr("data-wire", isCurrent ? prdKey(PrdSectionId.make(section.id)) : undefined),
            search,
          ).children(
            h.div.class("prd-sh").children(
              headingTag
                .class("prd-title")
                .attr("data-depth", `${section.level}`)
                .children(
                  // Only the arrow is the button: a title can hold a link, and a link
                  // inside the button would fold the section as it navigates.
                  button(
                    h.button
                      .class("prd-fold")
                      .attr("data-prd-fold", section.id)
                      .attr("aria-label", section.title),
                  ).children(
                    h.span.class("prd-fold-arrow").attr("aria-hidden", "true").children("›"),
                  ),
                  titleContentOf(h, markup, section),
                ),
              Array.flatMap(Array.fromOption(maybeId), (id) =>
                identityViews(
                  h,
                  id,
                  Option.contains(maybeCopied, id),
                  maybeCopiedLink,
                  search,
                  readers,
                ),
              ),
              headingNotesView(h, markup, section.id),
            ),
            headingNotePanelView(h, markup, section.id),
            Array.flatMap(Array.fromOption(maybeId), (id) =>
              Array.flatMap(Array.fromOption(sectionStatusOf(trace, id)), (status) =>
                statusLineView(
                  h,
                  markup,
                  id,
                  status,
                  Option.contains(maybePinned, id),
                  pinnedPath,
                  maybeCopiedLink,
                  maybePassageButton,
                ),
              ),
            ),
            commentsRowView(
              h,
              markup,
              threadsOn(markup.threads, section.id, "prd"),
              Option.some(section.id),
              maybePassageButton,
            ),
          ),
          isOpen &&
            panel(
              h.div
                .class("prose")
                .attr("data-prd-prose", section.id)
                .attr(PASSAGE_ATTRIBUTE, section.id),
            ).children(proseView(h, markup, section.id)),
        ),
  });
};

/**
 * What the PRD pane holds: the document head, then each section as a monospace header with its
 * copyable ID and status line over its prose. The current section's header has `data-current` and
 * `data-wire`, which the curve to its spec cards starts from. What the search matched is marked in
 * the headings and the prose, and a heading it matched is outlined, as is the active result. A
 * link's passage is underlined in the prose.
 */
const prdBodyView = (
  h: Html.H<Message>,
  trace: Trace,
  current: PrdSectionId | undefined,
  maybePinned: Option.Option<PrdSectionId>,
  isPrdCondensed: boolean,
  prdOpened: Record.ReadonlyRecord<string, boolean>,
  copied: PrdSectionId | undefined,
  copiedLink: string | undefined,
  pinnedPath: string,
  results: ReadonlyArray<SearchResult>,
  active: Node | undefined,
  maybePassage: Option.Option<typeof PassageStep.Type>,
  selectedSection: string,
  isSelectionOverLimit: boolean,
  readers: ReadonlyArray<SectionReader>,
  marked: string,
  held: string,
  maybeLinksOpen: Option.Option<PrdSectionId>,
  isLinksTransitive: boolean,
  docLinks: Readonly<Record<string, DocLinkTarget>>,
  notes: Notes,
  openedNotes: Record.ReadonlyRecord<string, boolean>,
  threads: ReadonlyArray<ThreadView>,
  canComment: boolean,
) => {
  const maybeCurrent = Option.fromUndefinedOr(current);
  const maybeCopied = Option.fromUndefinedOr(copied);
  const maybeCopiedLink = Option.fromUndefinedOr(copiedLink);
  const maybeActive = Option.fromUndefinedOr(active);
  const markup: Markup = {
    canComment,
    docLinks,
    document: documentOf(trace.prd.markdown),
    isLinksTransitive,
    linked: linkedMarksOf(trace, maybePassage, "prd"),
    marked: String.split(marked, " "),
    held: String.split(held, " "),
    marks: marksOf("prd", results),
    maybeCopied,
    maybeCopiedLink,
    statements: Record.fromIterableWith(trace.prd.statements, (statement) => [
      `${statement.line}`,
      statement.id,
    ]),
    maybeCurrent,
    maybeLinksOpen,
    maybePinned,
    notes,
    openedNotes,
    threaded: threadMarksOf(trace, threads, "prd"),
    threads,
    trace,
  };
  const folded: Folded = { isPrdCondensed, prdOpened };
  const searchOf = (sectionId: SectionId) =>
    nodeSearchOf(results, maybeActive, { id: sectionId, kind: "section" });
  const maybeTitle = Array.findFirst(trace.prd.sections, (section) => section.level === 1);
  const bodySections = Array.filter(trace.prd.sections, (section) => section.level > 1);
  return h.div.class("prd-body").children(
    headerView(
      h,
      trace,
      markup,
      maybeTitle,
      maybeCopied,
      maybeCopiedLink,
      folded,
      searchOf,
      readers,
      Option.flatMap(maybeTitle, (title) =>
        passageButtonFor(selectedSection, isSelectionOverLimit, title.id),
      ),
    ),
    Array.map(bodySections, (section) =>
      sectionView(
        h,
        trace,
        markup,
        section,
        maybeCurrent,
        maybePinned,
        pinnedPath,
        maybeCopied,
        maybeCopiedLink,
        passageButtonFor(selectedSection, isSelectionOverLimit, section.id),
        folded,
        searchOf,
        readers,
      ),
    ),
  );
};

/**
 * The PRD pane: the document as prose, with a status line and a copyable ID on each heading. The
 * pane scrolls on its own and its mount follows the section at its top. The body is one memoised
 * slot (`memoView`): it is rebuilt only when the trace, the current section, the pin, the folded sections, the
 * copied ID or link, the pinned link, the search, the passage or the room changes, so a
 * measurement or a hover never renders the document again, and a query only matches and marks:
 * the parsed document is shared.
 */
export const prdPaneView = (
  h: Html.H<Message>,
  trace: Trace,
  maybeCurrent: Option.Option<PrdSectionId>,
  maybePinned: Option.Option<PrdSectionId>,
  isPrdCondensed: boolean,
  prdOpened: Record.ReadonlyRecord<string, boolean>,
  maybeCopied: Option.Option<PrdSectionId>,
  maybeCopiedLink: Option.Option<string>,
  pinnedPath: string,
  results: ReadonlyArray<SearchResult>,
  maybeActive: Option.Option<Node>,
  maybePassage: Option.Option<typeof PassageStep.Type>,
  selectedSection: string,
  isSelectionOverLimit: boolean,
  readers: ReadonlyArray<SectionReader>,
  marked: string,
  held: string,
  maybeLinksOpen: Option.Option<PrdSectionId>,
  isLinksTransitive: boolean,
  docLinks: Readonly<Record<string, DocLinkTarget>> = NO_RESOLVED,
  footer: View.Children<Message, never> = [],
  notes: Notes = NO_NOTES,
  openedNotes: Record.ReadonlyRecord<string, boolean> = NO_OPENED,
  threads: ReadonlyArray<ThreadView> = NO_THREAD_LIST,
  canComment = false,
) =>
  h.div
    .attr("role", "region")
    .attr("aria-label", "PRD")
    .attr("data-prd-pane", "")
    .onMount(TrackPrdScroll())
    .attr(
      "style",
      styleText({
        "min-height": "0",
        "min-width": "0",
        "overflow-x": "hidden",
        "overflow-y": "auto",
      }),
    )
    .children(
      memoView(
        h,
        prdBodyView,
        trace,
        Option.getOrUndefined(maybeCurrent),
        maybePinned,
        isPrdCondensed,
        prdOpened,
        Option.getOrUndefined(maybeCopied),
        Option.getOrUndefined(maybeCopiedLink),
        pinnedPath,
        results,
        Option.getOrUndefined(maybeActive),
        maybePassage,
        selectedSection,
        isSelectionOverLimit,
        readers,
        marked,
        held,
        maybeLinksOpen,
        isLinksTransitive,
        docLinks,
        notes,
        openedNotes,
        threads,
        canComment,
      ),
      footer,
    );
