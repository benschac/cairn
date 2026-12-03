import type { Trace } from "@prddd/contract";
import { atLeast, type Revision, type RevisionBody } from "@prddd/contract/hosted";
import type { Html } from "@effect/ui/html";
import { VirtualList } from "@effect/ui-kit";
import { Array, DateTime, Option } from "effect";

import type { Message } from "../../message.ts";
import type { Model } from "../../model.ts";
import { readerView } from "../../view/readerView.ts";
import { readerRoute } from "../documents.ts";
import { historyMessage } from "../history.ts";
import { History, HistoryMessage, Reading, revisionsOfKind } from "../historyModel.ts";
import type { HostedModel } from "../model.ts";
import { pathOfRoute } from "../route.ts";

// THE HISTORY SCREENS (spec.hosted-launch.workspace-screens): a PRD's revisions, and one of them
// read under a banner. Both are drawn from `HostedModel.history`.

type Open = Extract<History, { readonly _tag: "Open" }>;

/** What each kind of revision is called when a document has more than one. */
const KINDS: Record<Revision["kind"], string> = { prd: "PRD", spec: "Spec" };

const MONTH_AND_DAY = { day: "numeric", locale: "en-GB", month: "short" } as const;

/** When a revision was saved, as "3 Nov". */
const dayOf = (revision: Revision): string => DateTime.formatUtc(revision.at, MONTH_AND_DAY);

/** When a revision was saved, as "3 Nov 2026, 10:00" (UTC). */
const timeOf = (revision: Revision): string =>
  DateTime.formatUtc(revision.at, {
    day: "numeric",
    hour: "2-digit",
    locale: "en-GB",
    minute: "2-digit",
    month: "short",
    year: "numeric",
  });

const historyPathOf = (open: Open): string =>
  `/w/${open.view.workspaceId}/d/${open.document}/history`;

const revisionPathOf = (open: Open, revision: Revision): string =>
  `${historyPathOf(open)}/${revision.id}`;

/** "restored from 2" for a revision made by a restore, when the list still has the one it came from. */
const restoredFromText = (open: Open, revision: Revision): Option.Option<string> =>
  Option.map(Option.fromNullOr(revision.restoredFrom), (from) =>
    Option.match(
      Array.findFirst(open.revisions, (listed) => listed.id === from),
      {
        onNone: () => "restored from an earlier revision",
        onSome: (source) => `restored from ${source.number}`,
      },
    ),
  );

const backToDocumentView = (h: Html.H<Message>, open: Open) =>
  h.a
    .class("btn")
    .attr("href", pathOfRoute(readerRoute(open.view.workspaceId, open.view)))
    .children("Back to the PRD");

const restoreButtonView = (h: Html.H<Message>, open: Open, revision: Revision, label: string) =>
  h.button
    .class("btn")
    .attr("type", "button")
    .attr("aria-label", `Restore revision ${revision.number}`)
    .disabled(open.isRestoring)
    .on("click", historyMessage(HistoryMessage.ClickedRestore({ revision: revision.id })))
    .children(label);

/** Which revision the question is about, named by kind (when there is a spec), number and author. */
const askedText = (open: Open): string =>
  Option.match(
    Option.flatMap(open.maybeAsked, (asked) =>
      Array.findFirst(open.revisions, (revision) => revision.id === asked),
    ),
    {
      onNone: () => "Restore this revision?",
      onSome: (revision) =>
        `Restore ${
          Array.some(open.revisions, (listed) => listed.kind === "spec")
            ? `${KINDS[revision.kind]} revision`
            : "revision"
        } ${revision.number}, by ${revision.author.name}, ${dayOf(revision)}?`,
    },
  );

/** What a restore says before it is asked, and after it was refused or made. */
const noticesView = (h: Html.H<Message>, open: Open) =>
  h.div.attr("data-notices", "").children(
    Option.isSome(open.maybeAsked)
      ? h.div
          .class("panel")
          .attr("role", "alert")
          .attr("data-restore-question", "")
          .children(
            h.p.attr("data-restore-target", "").children(askedText(open)),
            h.p.children(
              "This adds a new revision with this text. Comments, tasks and sharing do not change.",
            ),
            h.button
              .class("btn")
              .attr("type", "button")
              .disabled(open.isRestoring)
              .on("click", historyMessage(HistoryMessage.ClickedConfirmRestore()))
              .children("Restore"),
            h.button
              .class("btn")
              .attr("type", "button")
              .disabled(open.isRestoring)
              .on("click", historyMessage(HistoryMessage.ClickedCancelRestore()))
              .children("Cancel"),
          )
      : null,
    Option.getOrUndefined(
      Option.map(open.maybeError, (error) =>
        h.p.attr("role", "alert").attr("data-restore-error", "").children(error),
      ),
    ),
    Option.getOrUndefined(
      Option.map(open.maybeUnchanged, (number) =>
        h.p
          .attr("role", "status")
          .attr("data-unchanged", "")
          .children(`Nothing was added: that text is already revision ${number}.`),
      ),
    ),
    Option.getOrUndefined(
      Option.map(open.maybeRestored, (number) =>
        h.p
          .attr("role", "status")
          .attr("data-restored", "")
          .children(`Restored as revision ${number}.`),
      ),
    ),
  );

/** A revision's row, numbered by its place in the list so the number holds as rows leave the page. */
const rowView = (h: Html.H<Message>, open: Open, revision: Revision, place: number) =>
  h.li
    .key(revision.id)
    .attr("value", `${place}`)
    .attr("data-revision", revision.id)
    .children(
      h.a.attr("href", revisionPathOf(open, revision)).children(`Revision ${revision.number}`),
      h.span.attr("data-author", "").children(` by ${revision.author.name}`),
      h.span.attr("data-at", "").children(`, ${timeOf(revision)}`),
      Option.getOrUndefined(
        Option.map(restoredFromText(open, revision), (text) =>
          h.span.attr("data-restored-from", "").children(`, ${text}`),
        ),
      ),
      atLeast(open.view.access, "edit") ? restoreButtonView(h, open, revision, "Restore") : null,
    );

/** A revision's row height before the list measures it: one line. */
const REVISION_SIZE = 32;

/** The revisions of one kind, of which only those near the visible part of the page are in it. */
const revisionsView = (
  h: Html.H<Message>,
  open: Open,
  kind: Revision["kind"],
  revisions: ReadonlyArray<Revision>,
) =>
  VirtualList(h, {
    key: `revisions-${kind}`,
    props: {
      itemSize: REVISION_SIZE,
      keys: Array.map(revisions, (revision) => revision.id),
      scrollContainer: "nearest",
    },
    view: (virtualList) =>
      virtualList
        .list(h.ol.attr("data-revisions", kind))
        .children(
          Array.getSomes(
            Array.map(virtualList.items, (index) =>
              Option.map(Array.get(revisions, index), (revision) =>
                virtualList.item({ element: rowView(h, open, revision, index + 1), index }),
              ),
            ),
          ),
        ),
  });

/** The revisions of each kind the document has, newest first; the spec's has a heading once there is one. */
const listView = (h: Html.H<Message>, open: Open) => {
  const hasSpec = Array.some(open.revisions, (revision) => revision.kind === "spec");
  return Array.map(["prd", "spec"] as const, (kind) =>
    Array.match(revisionsOfKind(open.revisions, kind), {
      onEmpty: () => null,
      onNonEmpty: (revisions) =>
        h.section
          .key(kind)
          .children(
            hasSpec ? h.h3.children(KINDS[kind]) : null,
            revisionsView(h, open, kind, revisions),
          ),
    }),
  );
};

const failedView = (h: Html.H<Message>, error: string) => h.p.attr("role", "alert").children(error);

const loadingView = (h: Html.H<Message>) =>
  h.p.attr("role", "status").attr("data-loading", "").children("Loading the history...");

/** The history list: each revision's number, author, time and where it was restored from. */
export const historyScreenView = (h: Html.H<Message>, hosted: HostedModel) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", "history")
    .children(
      History.match(hosted.history, {
        Closed: () => null,
        Failed: ({ error }) => failedView(h, error),
        Loading: () => loadingView(h),
        Open: (open) =>
          Array.appendAll(
            [
              h.h2.children(`History of ${open.view.title}`),
              backToDocumentView(h, open),
              noticesView(h, open),
            ],
            listView(h, open),
          ),
      }),
    );

/** `Revision 2 of 5, by Ada, 3 Nov`: which revision this is of how many, who saved it and when. */
const bannerText = (open: Open, body: RevisionBody): string =>
  `Revision ${body.number} of ${Option.match(
    Array.head(revisionsOfKind(open.revisions, body.kind)),
    {
      onNone: () => body.number,
      onSome: ({ number }) => number,
    },
  )}, by ${body.author.name}, ${dayOf(body)}`;

/** One earlier revision, read-only in the reader, under its banner and a "Restore" for those who may. */
const readView = (
  h: Html.H<Message>,
  model: Model,
  open: Open,
  body: RevisionBody,
  trace: Trace,
) => [
  h.div
    .class("panel")
    .attr("role", "status")
    .attr("data-revision-banner", "")
    .children(
      h.p.attr("data-banner-text", "").children(bannerText(open, body)),
      h.a.class("btn").attr("href", historyPathOf(open)).children("Back to the history"),
      atLeast(open.view.access, "edit") ? restoreButtonView(h, open, body, "Restore") : null,
    ),
  noticesView(h, open),
  readerView(h, trace, model, "", {
    _tag: "PrdOnly",
    maybeCard: Option.some(
      h.div
        .class("panel")
        .attr("data-read-only", "")
        .children(h.p.children("This is an earlier revision. It cannot be edited here.")),
    ),
  }),
];

/** The reader on one revision of a PRD: its text as it was, read-only. */
export const revisionScreenView = (h: Html.H<Message>, model: Model, hosted: HostedModel) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", "revision")
    .children(
      History.match(hosted.history, {
        Closed: () => null,
        Failed: ({ error }) => failedView(h, error),
        Loading: () => loadingView(h),
        Open: (open) =>
          Reading.match(open.reading, {
            Failed: ({ error }) => [
              failedView(h, error),
              h.a.class("btn").attr("href", historyPathOf(open)).children("Back to the history"),
            ],
            Loading: () => loadingView(h),
            None: () => loadingView(h),
            Read: ({ body, trace }) => readView(h, model, open, body, trace),
          }),
      }),
    );
