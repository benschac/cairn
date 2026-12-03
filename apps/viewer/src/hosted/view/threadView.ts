import type { NoteId, SectionId, Trace } from "@prddd/contract";
import type { Comment, DocumentView, ThreadView } from "@prddd/contract/hosted";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, DateTime, Option } from "effect";

import { DETAIL_HEADING_ID } from "../../detail.ts";
import { renderMarkdown } from "../../markdown-renderer.ts";
import { hostedMessage, type Message } from "../../message.ts";
import { sectionTitleOf } from "../../trace.ts";
import {
  Composer,
  DiscussionMessage,
  Threads,
  isOwnComment,
  kindOfAuthor,
  notePathOf,
  threadWithRoot,
  threadsOf,
  type DiscussionView,
} from "../discussion.ts";
import { canCommentOn, discussionMessage } from "../discussionUpdate.ts";
import { readerRoute } from "../documents.ts";
import { isOpenAt } from "../guard.ts";
import { HostedMessage } from "../message.ts";
import { Account, type HostedModel } from "../model.ts";
import { pathOfRoute } from "../route.ts";

// THE THREADS IN THE READER (spec.hosted-launch.comments-in-the-reader)
//
// What the detail panel draws for a comment thread, and for the composer of a new one. The
// markers in the PRD pane are `prdPaneView.ts`'s.

/** The id of the composer's field, which its label names. */
export const COMPOSER_FIELD_ID = "thread-composer";

/** What a thread's comment is drawn with: markdown that writes no HTML, its headings below the panel's. */
const COMMENT_HEADING_OFFSET = 3;

/** When a comment was written, as "3 Nov 2026, 10:00" (UTC). */
const timeOf = (comment: Comment): string =>
  DateTime.formatUtc(comment.at, {
    day: "numeric",
    hour: "2-digit",
    locale: "en-GB",
    minute: "2-digit",
    month: "short",
    year: "numeric",
  });

/** What the panel's views read of the Model, as plain values. */
interface Context {
  readonly canComment: boolean;
  /** The PRD's address, which a comment's link continues. */
  readonly documentPath: string;
  readonly h: Html.H<Message>;
  readonly hosted: HostedModel;
  readonly trace: Trace;
  readonly view: DocumentView;
}

const headingView = (h: Html.H<Message>, title: string) =>
  h.h2.id(DETAIL_HEADING_ID).attr("tabindex", "-1").children(title);

const quoteView = (h: Html.H<Message>, attribute: string, text: string) =>
  h.blockquote.attr(attribute, "").children(text);

// THE COMPOSER

interface Writing {
  readonly body: string;
  readonly isSending: boolean;
  readonly maybeError: Option.Option<string>;
}

/** A field and its buttons: a failed send leaves the text here, with the reason above the buttons. */
const composerView = (
  h: Html.H<Message>,
  writing: Writing,
  label: string,
  canSend: boolean,
  extra: View.Children<Message, never> = [],
) =>
  h.div
    .attr("data-composer", "")
    .class("thread-composer")
    .children(
      h.label.attr("for", COMPOSER_FIELD_ID).children(label),
      h.textarea
        .id(COMPOSER_FIELD_ID)
        .class("editor-text")
        .attr("readonly", writing.isSending ? "" : undefined)
        .value(writing.body)
        .on("input", ({ value }) =>
          discussionMessage(DiscussionMessage.ChangedComposerBody({ body: value })),
        ),
      extra,
      Option.getOrUndefined(
        Option.map(writing.maybeError, (error) =>
          h.p.attr("role", "alert").attr("data-composer-error", "").children(error),
        ),
      ),
      h.div.class("actions").children(
        h.button
          .attr("type", "button")
          .class("btn")
          .attr("data-composer-send", "")
          .disabled(writing.isSending || !canSend)
          .on("click", discussionMessage(DiscussionMessage.SubmittedComposer()))
          .children("Send"),
        h.button
          .attr("type", "button")
          .class("btn")
          .attr("data-composer-cancel", "")
          .disabled(writing.isSending)
          .on("click", discussionMessage(DiscussionMessage.ClickedCancelComposer()))
          .children("Cancel"),
      ),
    );

/** The composer of a new thread: what it is about, then the field. */
const draftView = (context: Context, section: SectionId): View.Children<Message, never> => {
  const { h } = context;
  const { composer } = context.hosted.discussion;
  const heading = headingView(h, `Comment on ${sectionTitleOf(context.trace, section)}`);
  return Composer.guards.Starting(composer)
    ? [
        heading,
        Option.getOrNull(
          Option.map(Option.fromNullOr(composer.anchor.quote), (quote) =>
            quoteView(h, "data-thread-quote", quote),
          ),
        ),
        composerView(h, composer, "Your comment", context.canComment),
      ]
    : [heading, h.p.children("There is nothing to comment on.")];
};

// THE THREAD

/** What the thread is about, and the note when its text has since changed. */
const anchorView = (context: Context, thread: ThreadView) => {
  const { h } = context;
  const { anchor, anchorState } = thread;
  return h.section.attr("data-thread-anchor", "").children(
    anchorState.state === "attached"
      ? Option.getOrUndefined(
          Option.map(Option.fromNullOr(anchor.quote), (quote) =>
            quoteView(h, "data-thread-quote", quote),
          ),
        )
      : // The anchor's own quote is an earlier revision's text: only `original` says it may be shown.
        h.div.attr("data-anchor-changed", anchorState.reason).children(
          h.p.children("The text this was about has changed."),
          Option.match(Option.fromNullOr(anchorState.original), {
            onNone: () => h.p.children("It was about an earlier revision you can't open."),
            onSome: (original) =>
              quoteView(
                h,
                "data-original-quote",
                Option.getOrElse(Option.fromNullOr(original.quote), () => original.sectionTitle),
              ),
          }),
        ),
  );
};

/** The field that replaces a comment's text while it is edited, with the comment as it is now beside it when someone changed it first. */
const editView = (
  h: Html.H<Message>,
  editing: Extract<Composer, { readonly _tag: "Editing" }>,
  canSend: boolean,
) =>
  composerView(
    h,
    editing,
    "Your edit",
    canSend,
    Array.fromOption(
      Option.map(editing.maybeStale, (current) =>
        h.div
          .attr("data-stale-comment", "")
          .children(
            h.p.children("Someone changed this comment while you were editing it. It now reads:"),
            h.blockquote.children(current.body),
          ),
      ),
    ),
  );

const commentView = (context: Context, comment: Comment) => {
  const { h } = context;
  const { composer, maybeCopied } = context.hosted.discussion;
  const path = notePathOf(context.documentPath, comment.id);
  const maybeEditing = Option.liftPredicate(
    composer,
    (current): current is Extract<Composer, { readonly _tag: "Editing" }> =>
      Composer.guards.Editing(current) && current.comment === comment.id,
  );
  const isOwn =
    Account.guards.SignedIn(context.hosted.account) &&
    isOwnComment(context.hosted.account.me, comment.author);
  return h.li
    .key(comment.id)
    .attr("data-comment", comment.id)
    .class("thread-comment")
    .children(
      h.div
        .class("thread-comment-head")
        .children(
          h.strong.attr("data-comment-author", "").children(comment.author.name),
          " ",
          h.span
            .class("chip")
            .attr("data-author-kind", kindOfAuthor(comment.author))
            .children(kindOfAuthor(comment.author)),
          " ",
          h.time.attr("datetime", DateTime.formatIso(comment.at)).children(timeOf(comment)),
          Option.isSome(Option.fromNullOr(comment.editedAt)) ? " (edited)" : null,
        ),
      Option.match(maybeEditing, {
        onNone: () =>
          h.div
            .attr("data-comment-body", "")
            .children(renderMarkdown(comment.body, h, { headingOffset: COMMENT_HEADING_OFFSET })),
        onSome: (editing) => editView(h, editing, context.canComment),
      }),
      h.div.class("actions").children(
        h.button
          .attr("type", "button")
          .class("btn")
          .attr("data-copy-comment", comment.id)
          .on(
            "click",
            discussionMessage(DiscussionMessage.ClickedCopyComment({ id: comment.id, path })),
          )
          .children(Option.contains(maybeCopied, comment.id) ? "copied" : "Copy link"),
        isOwn && context.canComment && Option.isNone(maybeEditing)
          ? h.button
              .attr("type", "button")
              .class("btn")
              .attr("data-edit-comment", comment.id)
              .on(
                "click",
                discussionMessage(DiscussionMessage.ClickedEdit({ comment: comment.id })),
              )
              .children("Edit")
          : null,
      ),
    );
};

/**
 * Reply, Resolve and Reopen as far as the person's access allows; a signed-out reader is asked to
 * sign in. A reply being written stays when the access goes, with Send disabled, so it can be copied
 * or cancelled.
 */
const actionsView = (context: Context, thread: ThreadView): View.Children<Message, never> => {
  const { h } = context;
  const { composer, maybeRefusal, maybeResolving } = context.hosted.discussion;
  const isResolving = Option.contains(maybeResolving, thread.root);
  const isReplying = Composer.guards.Replying(composer) && composer.thread === thread.root;
  const replying = isReplying ? composerView(h, composer, "Your reply", context.canComment) : null;
  const refusal = Option.getOrUndefined(
    Option.map(
      Option.filter(maybeRefusal, (refused) => refused.thread === thread.root),
      ({ message }) => h.p.attr("role", "alert").attr("data-thread-refusal", "").children(message),
    ),
  );
  return context.canComment
    ? [
        replying,
        refusal,
        h.div.class("actions").children(
          isReplying
            ? null
            : h.button
                .attr("type", "button")
                .class("btn")
                .attr("data-thread-reply", "")
                .on(
                  "click",
                  discussionMessage(DiscussionMessage.ClickedReply({ thread: thread.root })),
                )
                .children("Reply"),
          thread.status === "open"
            ? h.button
                .attr("type", "button")
                .class("btn")
                .attr("data-thread-resolve", "")
                .disabled(isResolving)
                .on(
                  "click",
                  discussionMessage(DiscussionMessage.ClickedResolve({ thread: thread.root })),
                )
                .children("Resolve")
            : h.button
                .attr("type", "button")
                .class("btn")
                .attr("data-thread-reopen", "")
                .disabled(isResolving)
                .on(
                  "click",
                  discussionMessage(DiscussionMessage.ClickedReopen({ thread: thread.root })),
                )
                .children("Reopen"),
        ),
      ]
    : isOpenAt(context.hosted.maybeRoute, context.hosted.account)
      ? [
          replying,
          h.button
            .attr("type", "button")
            .class("btn")
            .attr("data-thread-sign-in", "")
            .on("click", hostedMessage(HostedMessage.ClickedSignIn()))
            .children("Sign in to comment"),
        ]
      : [replying];
};

const threadBodyView = (context: Context, thread: ThreadView): View.Children<Message, never> => {
  const { h } = context;
  const title =
    thread.anchorState.state === "changed" && thread.anchorState.original !== null
      ? thread.anchorState.original.sectionTitle
      : Option.match(Option.fromNullOr(thread.anchor.section), {
          onNone: () => context.view.title,
          onSome: (id) => sectionTitleOf(context.trace, id),
        });
  return [
    headingView(h, `Comment thread on ${title}`),
    h.p.attr("data-thread-status", thread.status).children(
      thread.status === "open"
        ? "Open"
        : Option.match(Option.fromNullOr(thread.resolvedBy), {
            onNone: () => "Resolved",
            onSome: (by) => `Resolved by ${by.name}`,
          }),
    ),
    anchorView(context, thread),
    h.ol
      .class("thread-comments")
      .children(Array.map(thread.comments, (comment) => commentView(context, comment))),
    h.div.attr("data-thread-actions", "").children(actionsView(context, thread)),
  ];
};

/** The thread the panel is open on: it, or why it is not there. */
const threadView = (context: Context, root: NoteId): View.Children<Message, never> => {
  const { h } = context;
  const { threads } = context.hosted.discussion;
  return Threads.match(threads, {
    Failed: ({ error }): View.Children<Message, never> => [
      headingView(h, "Comment thread"),
      h.p.attr("role", "alert").children(`The threads could not be loaded: ${error}`),
      h.button
        .attr("type", "button")
        .class("btn")
        .attr("data-threads-retry", "")
        .on("click", discussionMessage(DiscussionMessage.ClickedRetryThreads()))
        .children("Try again"),
    ],
    Idle: (): View.Children<Message, never> => [headingView(h, "Comment thread")],
    Loading: (): View.Children<Message, never> => [
      headingView(h, "Comment thread"),
      h.p.attr("role", "status").children("Loading the thread..."),
    ],
    Shown: ({ threads: held }): View.Children<Message, never> =>
      Option.match(threadWithRoot(held, root), {
        onNone: (): View.Children<Message, never> => [
          headingView(h, "Comment thread"),
          h.p.attr("data-thread-missing", "").children("This thread is not available."),
        ],
        onSome: (thread) => threadBodyView(context, thread),
      }),
  });
};

/**
 * What the reader of a PRD is given of its discussion: the threads its panes mark, whether the
 * person may comment, and what the detail panel draws for a thread.
 */
export const discussionViewOf = (
  h: Html.H<Message>,
  hosted: HostedModel,
  trace: Trace,
  view: DocumentView,
): DiscussionView => {
  const canComment = canCommentOn(hosted, view);
  const context: Context = {
    canComment,
    documentPath: pathOfRoute(readerRoute(view.workspaceId, view)),
    h,
    hosted,
    trace,
    view,
  };
  return {
    canComment,
    maybeThreadsOf: Option.some({
      draft: (section) => draftView(context, section),
      thread: (root) => threadView(context, root),
    }),
    threads: threadsOf(hosted.discussion),
  };
};

/** A failed load's notice, with the way to ask again. */
const retryNoticeView = (h: Html.H<Message>, attribute: string, text: string) =>
  h.p
    .attr("role", "alert")
    .attr(attribute, "")
    .children(
      text,
      h.button
        .attr("type", "button")
        .class("btn")
        .attr("data-threads-retry", "")
        .on("click", discussionMessage(DiscussionMessage.ClickedRetryThreads()))
        .children("Try again"),
    );

/**
 * What the threads' failed load says outside the panel, with the way to ask again: a first load
 * that failed, or a refresh that failed beside the threads still shown; nothing otherwise.
 */
export const threadsNoticeView = (h: Html.H<Message>, hosted: HostedModel) => {
  const { maybeRefreshError, threads } = hosted.discussion;
  // The slot is always drawn, so a notice that arrives does not move the reader.
  return h.div.attr("data-threads-slot", "").children(
    Threads.guards.Failed(threads)
      ? retryNoticeView(
          h,
          "data-threads-failed",
          `The comments could not be loaded: ${threads.error} `,
        )
      : Option.match(maybeRefreshError, {
          onNone: () => null,
          onSome: (error) =>
            retryNoticeView(
              h,
              "data-threads-refresh-failed",
              `The comments could not be refreshed: ${error} `,
            ),
        }),
  );
};
