import { NoteId, SectionId } from "@prddd/contract";
import {
  Anchor,
  Comment,
  ThreadView,
  type Author,
  type Me,
  type RevisionKind,
} from "@prddd/contract/hosted";
import type { View } from "@effect/ui";
import { UiSchema, UiStruct } from "@effect/ui";
import { Array, DateTime, Option, Order, Schema, String } from "effect";

import type { Message } from "../message.ts";

// THE MODEL AND MESSAGES OF COMMENT THREADS (spec.hosted-launch.comments-in-the-reader)
//
// `HostedModel.discussion` is one field and `HostedMessage.Discussion` one case, so this screen
// shares nothing else with the others. Its Commands and update are in `discussionUpdate.ts`, its
// views in `view/threadView.ts`. The thread the panel shows is a node of the detail panel's trail
// (`detail.ts`), not a field here.

/** What a send of a comment, a reply or an edit can come to. */
export const CommentFailure = UiSchema.TaggedEnum({
  /** The room refused it, or the request did not get through, with the reason to show. */
  Refused: { message: Schema.String },
  /** Someone edited the comment first: the comment as it is now. */
  Stale: { current: Schema.toType(Comment) },
});
export type CommentFailure = typeof CommentFailure.Type;

/** The threads of the PRD the reader shows, as they load. */
export const Threads = UiSchema.TaggedEnum({
  Failed: { document: Schema.String, error: Schema.String },
  Idle: {},
  Loading: { document: Schema.String },
  Shown: { document: Schema.String, threads: Schema.Array(Schema.toType(ThreadView)) },
});
export type Threads = typeof Threads.Type;

/** The text a send of a comment went with, and the key that makes the room write it once. */
export const SentWith = Schema.Struct({ body: Schema.String, clientId: Schema.String });
export type SentWith = typeof SentWith.Type;

/**
 * What the person is writing: nothing, a new thread, a reply to a thread, or the new text of one of
 * their comments. A failed send keeps what was written, with the reason.
 */
export const Composer = UiSchema.TaggedEnum({
  Closed: {},
  Editing: {
    body: Schema.String,
    comment: NoteId,
    isSending: Schema.Boolean,
    maybeError: Schema.Option(Schema.String),
    /** The comment as someone else's edit left it, which the person's text is shown beside. */
    maybeStale: Schema.Option(Schema.toType(Comment)),
    thread: NoteId,
    /** The version the edit is based on. */
    version: Schema.Int,
  },
  Replying: {
    body: Schema.String,
    isSending: Schema.Boolean,
    maybeError: Schema.Option(Schema.String),
    /** The text and key of each send that failed: see `Starting`. */
    retries: Schema.Array(SentWith),
    /** Which send of the discussion is on its way from this composer: see `Starting`. */
    submission: Schema.Int,
    thread: NoteId,
  },
  Starting: {
    /** What the thread is about: its anchor holds the revision that was being read. */
    anchor: Schema.toType(Anchor),
    body: Schema.String,
    isSending: Schema.Boolean,
    maybeError: Schema.Option(Schema.String),
    /**
     * The text and key of each send that failed. A send of one of those texts again reuses its key:
     * the first may have been written with only its answer lost, and the room answers the same key
     * with what it wrote then, not a second thread. Other text is a new write, with a new key, and a
     * failure of it keeps the earlier keys.
     */
    retries: Schema.Array(SentWith),
    /** Which send of the discussion is on its way from this composer, so only its own answer settles it. */
    submission: Schema.Int,
  },
});
export type Composer = typeof Composer.Type;

/** The threads of the PRD the reader shows, and what is being written in them. */
export const Discussion = Schema.Struct({
  composer: Composer,
  /** The comment whose link was last copied, which its button reads "copied" for. */
  maybeCopied: Schema.Option(Schema.String),
  /** The `/note/<id>` address already opened, so closing the thread does not open it again. */
  maybeFollowed: Schema.Option(Schema.String),
  /** The revision of the PRD the threads were last asked at, so a newer one asks again: a changed passage changes its thread's note. */
  maybeAsked: Schema.Option(Schema.String),
  /**
   * The threads changed (over the room, or by the person's own write) since the list was last asked
   * for, so a list on its way may lack the change: it is asked for again when it lands.
   */
  isOutdated: Schema.Boolean,
  /**
   * Why the last refresh of the threads shown failed. The threads stay, and the room's messages
   * keep them current; Try again asks for them again.
   */
  maybeRefreshError: Schema.Option(Schema.String),
  /** The thread a resolve or a reopen is on its way for. */
  maybeResolving: Schema.Option(NoteId),
  /** How many comments the composer has sent, which numbers each send so only its answer settles it. */
  sends: Schema.Int,
  /** Why the last resolve or reopen was refused, and the thread it was for, which alone shows it. */
  maybeRefusal: Schema.Option(
    Schema.Struct({
      message: Schema.String,
      /** The thread's status when it was refused: a room update with the other one ends the refusal. */
      status: Schema.Literals(["open", "resolved"]),
      thread: NoteId,
    }),
  ),
  threads: Threads,
});
export type Discussion = typeof Discussion.Type;

/** A hosted build that has asked for no threads. */
export const NO_DISCUSSION: Discussion = {
  composer: Composer.Closed(),
  isOutdated: false,
  maybeAsked: Option.none(),
  maybeCopied: Option.none(),
  maybeFollowed: Option.none(),
  maybeRefreshError: Option.none(),
  maybeRefusal: Option.none(),
  maybeResolving: Option.none(),
  sends: 0,
  threads: Threads.Idle(),
};

/** What happens to the threads, named as a fact. */
export const DiscussionMessage = UiSchema.TaggedEnum({
  /** The composer's text changed. */
  ChangedComposerBody: { body: Schema.String },
  /** "Cancel" under the composer. */
  ClickedCancelComposer: {},
  /** "Comment" beside the selected passage of a section. */
  ClickedCommentOnPassage: { section: SectionId },
  /** "Comment" on a heading, for the whole section. */
  ClickedCommentOnSection: { section: SectionId },
  /** A comment's "Copy link": its own `/note/<id>` path. */
  ClickedCopyComment: { id: Schema.String, path: Schema.String },
  /** "Edit" on the person's own comment. */
  ClickedEdit: { comment: NoteId },
  /** "Reply" under a thread. */
  ClickedReply: { thread: NoteId },
  /** "Reopen" on a resolved thread. */
  ClickedReopen: { thread: NoteId },
  /** "Resolve" on an open thread. */
  ClickedResolve: { thread: NoteId },
  /** "Try again" under the note that says the threads could not be loaded. */
  ClickedRetryThreads: {},
  /** A marker, a heading's count or a link opened a thread. */
  ClickedThread: { thread: NoteId },
  /** The clipboard took a comment's link, or refused it. */
  CompletedCopyComment: { id: Schema.String, isCopied: Schema.Boolean },
  /** `PATCH /api/documents/:id/comments/:note`: the comment as it is now, or why not. */
  SettledEdit: {
    comment: NoteId,
    result: Schema.Result(Schema.toType(Comment), CommentFailure),
  },
  /** `GET /api/documents/:id/threads`: every thread, or why not. */
  SettledLoadThreads: {
    document: Schema.String,
    result: Schema.Result(Schema.Array(Schema.toType(ThreadView)), Schema.String),
  },
  /** `POST /api/documents/:id/threads/:root/replies`: the reply, or why not. */
  SettledReply: {
    /** The key the reply was sent with, which a send of the same text after a failure reuses. */
    clientId: Schema.String,
    result: Schema.Result(Schema.toType(Comment), CommentFailure),
    /** Which send it answers. */
    submission: Schema.Int,
    thread: NoteId,
  },
  /** A resolve or a reopen: the thread as it is now, or why not. */
  SettledSetResolved: {
    result: Schema.Result(Schema.toType(ThreadView), CommentFailure),
    thread: NoteId,
  },
  /** `POST /api/documents/:id/threads`: the first comment, or why not. */
  SettledStart: {
    /** What the thread is about, which says which composer sent it. */
    anchor: Schema.toType(Anchor),
    /** The key the thread was sent with, which a send of the same text after a failure reuses. */
    clientId: Schema.String,
    result: Schema.Result(Schema.toType(Comment), CommentFailure),
    /** Which send it answers. */
    submission: Schema.Int,
  },
  /** "Send" under the composer. */
  SubmittedComposer: {},
});
export type DiscussionMessage = typeof DiscussionMessage.Type;

// WHAT THE READER IS GIVEN

/** What the detail panel draws for a thread, or for the composer of a new one. */
export interface ThreadsOf {
  readonly draft: (section: SectionId) => View.Children<Message, never>;
  readonly thread: (root: NoteId) => View.Children<Message, never>;
}

/** The detail panel's threads when the build has none. */
export const NO_THREADS: ThreadsOf = { draft: () => [], thread: () => [] };

/** The threads of the PRD as the panes mark them. */
export const NO_THREAD_LIST: ReadonlyArray<ThreadView> = [];

/**
 * What the reader draws of the discussion: the threads to mark, whether the person may comment, and
 * the panel, which a reader with no discussion, such as an earlier revision's, does not open.
 */
export interface DiscussionView {
  readonly canComment: boolean;
  readonly maybeThreadsOf: Option.Option<ThreadsOf>;
  readonly threads: ReadonlyArray<ThreadView>;
}

/** A reader with no discussion. */
export const NO_DISCUSSION_VIEW: DiscussionView = {
  canComment: false,
  maybeThreadsOf: Option.none(),
  threads: NO_THREAD_LIST,
};

// THE THREADS

/** The threads the model holds, for the PRD it holds them for. */
export const threadsOf = (discussion: Discussion): ReadonlyArray<ThreadView> =>
  Threads.guards.Shown(discussion.threads) ? discussion.threads.threads : NO_THREAD_LIST;

const startOf = (thread: ThreadView): number =>
  DateTime.toEpochMillis(Array.headNonEmpty(thread.comments).at);

export const byStart = Order.mapInput(Order.Number, startOf);

/** A comment is the thread's root when it is the thread's first. */
export const threadWithComment = (
  threads: ReadonlyArray<ThreadView>,
  comment: string,
): Option.Option<ThreadView> =>
  Array.findFirst(threads, (thread) =>
    Array.some(thread.comments, (each) => String.Equivalence(each.id, comment)),
  );

/** The thread with this root. */
export const threadWithRoot = (
  threads: ReadonlyArray<ThreadView>,
  root: string,
): Option.Option<ThreadView> =>
  Array.findFirst(threads, (thread) => String.Equivalence(thread.root, root));

/** The threads about a section of one kind of revision, open or resolved, oldest first. */
export const threadsOn = (
  threads: ReadonlyArray<ThreadView>,
  section: string,
  on: RevisionKind,
): ReadonlyArray<ThreadView> =>
  Array.sort(
    Array.filter(
      threads,
      (thread) =>
        thread.anchor.on === on &&
        Option.exists(Option.fromNullOr(thread.anchor.section), (each) =>
          String.Equivalence(each, section),
        ),
    ),
    byStart,
  );

/**
 * The threads about no section the document has: the whole document, or a section that is gone.
 * The title's heading holds them, so a thread is never out of reach.
 */
export const threadsOutside = (
  threads: ReadonlyArray<ThreadView>,
  sections: ReadonlyArray<string>,
  on: RevisionKind,
): ReadonlyArray<ThreadView> =>
  Array.sort(
    Array.filter(
      threads,
      (thread) =>
        thread.anchor.on === on &&
        !Option.exists(Option.fromNullOr(thread.anchor.section), (each) =>
          Array.contains(sections, each),
        ),
    ),
    byStart,
  );

/** A thread replaced by its newer self, or added when the model had none with its root. */
export const threadsWith = (
  threads: ReadonlyArray<ThreadView>,
  thread: ThreadView,
): ReadonlyArray<ThreadView> =>
  Option.match(
    Array.findFirstIndex(threads, (each) => String.Equivalence(each.root, thread.root)),
    {
      onNone: () => Array.append(threads, thread),
      onSome: () =>
        Array.map(threads, (each) => (String.Equivalence(each.root, thread.root) ? thread : each)),
    },
  );

/**
 * A thread the room sent for the PRD the model holds threads of: it replaces its older self, and a
 * list on its way, which may have been read before it, is asked for again when it lands.
 */
export const threadReceived = (
  discussion: Discussion,
  document: string,
  thread: ThreadView,
): Discussion =>
  Threads.guards.Shown(discussion.threads) && discussion.threads.document === document
    ? UiStruct.evolve(discussion, {
        isOutdated: () => true,
        // A refused resolve or reopen that the room shows done after all says nothing true any more.
        maybeRefusal: Option.filter(
          (refused) => refused.thread !== thread.root || refused.status === thread.status,
        ),
        threads: () =>
          Threads.Shown({
            document,
            threads: threadsWith(threadsOf(discussion), thread),
          }),
      })
    : Threads.guards.Loading(discussion.threads) && discussion.threads.document === document
      ? UiStruct.evolve(discussion, { isOutdated: () => true })
      : discussion;

/** A thread a request started: added unless the room's own message for it came first and holds more. */
export const threadStarted = (
  threads: ReadonlyArray<ThreadView>,
  thread: ThreadView,
): ReadonlyArray<ThreadView> =>
  Array.some(threads, (each) => String.Equivalence(each.root, thread.root))
    ? threads
    : Array.append(threads, thread);

/**
 * The thread as a resolve or a reopen left it: only whether it is resolved, and by whom, is taken
 * from the answer, so a reply the room sent in the meantime is kept.
 */
export const threadResolved = (
  threads: ReadonlyArray<ThreadView>,
  resolved: ThreadView,
): ReadonlyArray<ThreadView> =>
  Array.some(threads, (each) => String.Equivalence(each.root, resolved.root))
    ? Array.map(threads, (each) =>
        String.Equivalence(each.root, resolved.root)
          ? UiStruct.evolve(each, {
              resolvedAt: () => resolved.resolvedAt,
              resolvedBy: () => resolved.resolvedBy,
              status: () => resolved.status,
            })
          : each,
      )
    : Array.append(threads, resolved);

/** A comment added to its thread, unless the thread has it already: the room's message may come first. */
export const commentAdded = (thread: ThreadView, comment: Comment): ThreadView =>
  Array.some(thread.comments, (each) => String.Equivalence(each.id, comment.id))
    ? thread
    : UiStruct.evolve(thread, {
        comments: (comments) =>
          Array.sort(
            Array.append(comments, comment),
            Order.mapInput(Order.Number, (each: Comment) => DateTime.toEpochMillis(each.at)),
          ),
      });

/** A comment in its thread replaced by its edited self, unless the thread holds a later version of it. */
export const commentReplaced = (thread: ThreadView, comment: Comment): ThreadView =>
  UiStruct.evolve(thread, {
    comments: Array.map((each) =>
      String.Equivalence(each.id, comment.id) && each.version <= comment.version ? comment : each,
    ),
  });

/** The thread a first comment started, as the room holds it until its own message says more. */
export const startedThread = (anchor: Anchor, comment: Comment): ThreadView => ({
  anchor,
  anchorState: { state: "attached" },
  comments: [comment],
  resolvedAt: null,
  resolvedBy: null,
  root: comment.thread,
  status: "open",
});

// THE ADDRESS

const NOTE_STEP = /^note\/(n_[a-z0-9]{6,})\/?$/u;

/** The comment a reader's address names after the document: `note/<id>`. */
export const noteOfSteps = (steps: string): Option.Option<string> =>
  Option.flatMap(String.match(NOTE_STEP)(steps), (matched) => Array.get(matched, 1));

/** A comment's link: the document's address followed by `/note/<id>`. */
export const notePathOf = (documentPath: string, id: string): string =>
  `${documentPath}/note/${id}`;

// WHO WROTE IT

/** Whether a comment is the signed-in person's own: the only ones they may edit. */
export const isOwnComment = (me: Me, author: Author): boolean =>
  author.principal.kind === "user" && author.principal.userId === me.user.id;

/** What the thread says an author is: a person, or an agent acting for one. */
export const kindOfAuthor = (author: Author): "agent" | "person" =>
  author.principal.kind === "agent" ? "agent" : "person";
