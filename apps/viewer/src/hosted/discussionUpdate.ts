import { NoteId, SectionId, type Trace } from "@prddd/contract";
import {
  Anchor,
  atLeast,
  randomId,
  type DocumentView,
  type ThreadView,
} from "@prddd/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Option, Result, Schema, String } from "effect";
import { FetchHttpClient } from "effect/http";

import type { DetailNode } from "../detail.ts";
import { foundPassageOf } from "../links.ts";
import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import type { Return } from "../update.ts";
import { editComment, fetchThreads, replyToThread, setThreadResolved, startThread } from "./api.ts";
import { Opened } from "./directory.ts";
import {
  CommentFailure,
  Composer,
  Discussion,
  DiscussionMessage,
  NO_DISCUSSION,
  Threads,
  type SentWith,
  commentAdded,
  commentReplaced,
  noteOfSteps,
  startedThread,
  threadWithComment,
  threadWithRoot,
  threadsOf,
  threadResolved,
  threadStarted,
} from "./discussion.ts";
import { HostedMessage } from "./message.ts";
import { startsWithTitle } from "./prdTrace.ts";
import { Account, type HostedModel } from "./model.ts";
import { HostedRoute } from "./route.ts";

// THE DISCUSSION (spec.hosted-launch.comments-in-the-reader)
//
// The Commands and the update of the comment threads of the PRD the reader shows; `discussion.ts`
// has the Model and Messages. A thread is a node of the detail panel's trail, so opening one sets
// `Model.detail` as well as the discussion.

/** A fact of the discussion, as the hosted Message that carries it. */
export const discussionMessage = (message: DiscussionMessage) =>
  hostedMessage(HostedMessage.Discussion({ message }));

// COMMANDS

/** Asks for every thread of the PRD, open and resolved. */
export const LoadThreads = Command.make(
  "LoadThreads",
  { args: { document: Schema.String }, mode: "switch" },
  ({ document }) =>
    fetchThreads(document).pipe(
      Effect.result,
      Effect.map((result) =>
        discussionMessage(DiscussionMessage.SettledLoadThreads({ document, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** The key a send goes with: the one a failed send of the same text went with, else a new one. */
const clientIdOf = (maybeClientId: Option.Option<string>) =>
  Option.match(maybeClientId, {
    onNone: () => Effect.sync(() => randomId("cl")),
    onSome: Effect.succeed,
  });

/** Sends a new thread: its anchor and its first comment, with the key of a failed send of it. */
export const PostThread = Command.make(
  "PostThread",
  {
    args: {
      anchor: Schema.toType(Anchor),
      body: Schema.String,
      document: Schema.String,
      maybeClientId: Schema.Option(Schema.String),
      submission: Schema.Int,
    },
  },
  ({ anchor, body, document, maybeClientId, submission }) =>
    Effect.gen(function* () {
      const clientId = yield* clientIdOf(maybeClientId);
      const result = yield* Effect.result(startThread(document, { anchor, body, clientId }));
      return discussionMessage(
        DiscussionMessage.SettledStart({ anchor, clientId, result, submission }),
      );
    }).pipe(Effect.provide(FetchHttpClient.layer)),
);

/** Sends a reply to a thread, with the key of a failed send of it. */
export const PostReply = Command.make(
  "PostReply",
  {
    args: {
      body: Schema.String,
      document: Schema.String,
      maybeClientId: Schema.Option(Schema.String),
      submission: Schema.Int,
      thread: NoteId,
    },
  },
  ({ body, document, maybeClientId, submission, thread }) =>
    Effect.gen(function* () {
      const clientId = yield* clientIdOf(maybeClientId);
      const result = yield* Effect.result(replyToThread(document, thread, { body, clientId }));
      return discussionMessage(
        DiscussionMessage.SettledReply({ clientId, result, submission, thread }),
      );
    }).pipe(Effect.provide(FetchHttpClient.layer)),
);

/** Sends the new text of a comment, with the version it was based on. */
export const PostEdit = Command.make(
  "PostEdit",
  {
    args: { body: Schema.String, comment: NoteId, document: Schema.String, version: Schema.Int },
  },
  ({ body, comment, document, version }) =>
    editComment(document, comment, { body, version }).pipe(
      Effect.result,
      Effect.map((result) => discussionMessage(DiscussionMessage.SettledEdit({ comment, result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Resolves a thread, or reopens it. */
export const PostResolved = Command.make(
  "PostResolved",
  { args: { document: Schema.String, isResolved: Schema.Boolean, thread: NoteId } },
  ({ document, isResolved, thread }) =>
    setThreadResolved(document, thread, isResolved).pipe(
      Effect.result,
      Effect.map((result) =>
        discussionMessage(DiscussionMessage.SettledSetResolved({ result, thread })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Writes a comment's link to the clipboard, with the page's origin in front, and says whether the browser took it. */
export const CopyComment = Command.make(
  "CopyComment",
  { args: { id: Schema.String, path: Schema.String } },
  ({ id, path }) =>
    Effect.tryPromise({
      catch: () => "The clipboard refused the link.",
      try: () => navigator.clipboard.writeText(`${location.origin}${path}`),
    }).pipe(
      Effect.result,
      Effect.map((result) =>
        discussionMessage(
          DiscussionMessage.CompletedCopyComment({ id, isCopied: Result.isSuccess(result) }),
        ),
      ),
    ),
);

// THE MODEL

const withDiscussion = (
  model: Model,
  hosted: HostedModel,
  discussion: Discussion,
  detail: Option.Option<ReadonlyArray<DetailNode>> = Option.none(),
): Model =>
  UiStruct.evolve(model, {
    detail: (current) => Option.getOrElse(detail, () => current),
    maybeHosted: () => Option.some(UiStruct.evolve(hosted, { discussion: () => discussion })),
  });

const shownOf = (hosted: HostedModel) =>
  Option.liftPredicate(hosted.documents.opened, Opened.guards.Shown);

/** Whether the person may start a thread, reply and resolve on the PRD: signed in, with comment access. */
export const canCommentOn = (hosted: HostedModel, view: DocumentView): boolean =>
  Account.guards.SignedIn(hosted.account) && atLeast(view.access, "comment");

/** What a failed send says. */
const failureText = (failure: CommentFailure): string =>
  CommentFailure.match(failure, {
    Refused: ({ message }) => message,
    Stale: () => "The comment was changed while you were editing it.",
  });

const decodeAnchor = Schema.decodeUnknownOption(Anchor);

/** Whether `section` is the title the reader gave a PRD whose text starts with no heading. */
const isMadeUpTitle = (markdown: string, trace: Trace, section: SectionId): boolean =>
  !startsWithTitle(markdown) &&
  Option.exists(
    Array.findFirst(trace.prd.sections, (each) => each.level === 1),
    (title) => title.id === section,
  );

/** The composer of a new thread on a section, whose anchor holds the revision being read. */
const startedOn = (
  model: Model,
  hosted: HostedModel,
  section: SectionId,
  isPassage: boolean,
): Return =>
  Option.match(
    Option.flatMap(shownOf(hosted), (shown) =>
      canCommentOn(hosted, shown.view)
        ? Option.flatMap(
            isPassage
              ? Option.map(
                  Option.flatMap(
                    Option.filter(
                      model.maybeSelectedPassage,
                      (selection) => selection.section === section,
                    ),
                    (selection) => foundPassageOf(shown.trace, selection),
                  ),
                  ({ quote }) => Option.some<string>(quote),
                )
              : Option.some(Option.none<string>()),
            (maybeQuote) =>
              // A title the reader made up, for text that comes before any heading, is not in the revision: it is the whole document.
              isMadeUpTitle(shown.view.markdown, shown.trace, section)
                ? decodeAnchor({
                    document: shown.view.id,
                    on: "prd",
                    quote: null,
                    revision: shown.view.current.prd,
                    section: null,
                  })
                : decodeAnchor({
                    document: shown.view.id,
                    on: "prd",
                    quote: Option.getOrNull(maybeQuote),
                    revision: shown.view.current.prd,
                    section,
                  }),
          )
        : Option.none(),
    ),
    {
      onNone: () => ({ model }),
      onSome: (anchor) => ({
        model: withDiscussion(
          model,
          hosted,
          UiStruct.evolve(hosted.discussion, {
            composer: () =>
              Composer.Starting({
                anchor,
                body: "",
                isSending: false,
                maybeError: Option.none(),
                retries: [],
                submission: 0,
              }),
            maybeRefusal: () => Option.none(),
          }),
          Option.some([{ id: section, kind: "draft" }]),
        ),
      }),
    },
  );

/** The trail with the thread open. */
const onThread = (thread: NoteId): Option.Option<ReadonlyArray<DetailNode>> =>
  Option.some([{ id: thread, kind: "thread" }]);

/** The composer the thread keeps open: a reply or an edit being written in it stays through its reopening. */
const composerAfterOpening = (composer: Composer, thread: NoteId): Composer =>
  (Composer.guards.Replying(composer) || Composer.guards.Editing(composer)) &&
  composer.thread === thread
    ? composer
    : Composer.Closed();

const threadOpened = (model: Model, hosted: HostedModel, thread: NoteId): Return => ({
  model: withDiscussion(
    model,
    hosted,
    // A refusal stays: it names its thread, which alone shows it, so going back to that thread still says why.
    UiStruct.evolve(hosted.discussion, {
      composer: (composer) => composerAfterOpening(composer, thread),
    }),
    onThread(thread),
  ),
});

/** The thread a resolve or a reopen left, in the threads the model holds, taking only its resolved state. */
const threadsResolved = (
  discussion: Discussion,
  document: string,
  thread: Parameters<typeof threadResolved>[1],
) =>
  UiStruct.evolve(discussion, {
    threads: (threads) =>
      Threads.guards.Shown(threads) && threads.document === document
        ? Threads.Shown({ document, threads: threadResolved(threads.threads, thread) })
        : threads,
  });

const sameAnchor = Schema.toEquivalence(Anchor);

/** The composer's text changed; a send in flight keeps the text it sent. */
const bodyChanged = (composer: Composer, body: string): Composer =>
  Composer.match(composer, {
    Closed: () => composer,
    Editing: (editing) =>
      editing.isSending ? composer : UiStruct.evolve(editing, { body: () => body }),
    Replying: (replying) =>
      replying.isSending ? composer : UiStruct.evolve(replying, { body: () => body }),
    Starting: (starting) =>
      starting.isSending ? composer : UiStruct.evolve(starting, { body: () => body }),
  });

/** The key of a failed send to reuse: only one of the same text, since other text is a new write. */
const retryKeyOf = (composer: {
  readonly body: string;
  readonly retries: ReadonlyArray<SentWith>;
}): Option.Option<string> =>
  Option.map(
    Array.findFirst(composer.retries, ({ body }) => String.Equivalence(body, composer.body)),
    ({ clientId }) => clientId,
  );

/** The failed sends with this one's text and key added: each text keeps the key it was first sent with. */
const retriesWith = (retries: ReadonlyArray<SentWith>, sent: SentWith): ReadonlyArray<SentWith> =>
  Array.some(retries, ({ body }) => String.Equivalence(body, sent.body))
    ? retries
    : Array.append(retries, sent);

/** The composer with its send on its way, and the Command that sends it. */
const submitted = (model: Model, hosted: HostedModel, document: string): Return => {
  const { composer } = hosted.discussion;
  // Each send is numbered, so an answer to an earlier one does not settle a later.
  const submission = hosted.discussion.sends + 1;
  const sending = (next: Composer, command: NonNullable<Return["commands"]>[number]): Return => ({
    commands: [command],
    model: withDiscussion(
      model,
      hosted,
      UiStruct.evolve(hosted.discussion, { composer: () => next, sends: () => submission }),
    ),
  });
  return Composer.match(composer, {
    Closed: () => ({ model }),
    Editing: (editing) =>
      editing.isSending || String.isEmpty(String.trim(editing.body))
        ? { model }
        : sending(
            UiStruct.evolve(editing, { isSending: () => true, maybeError: () => Option.none() }),
            PostEdit.make({
              body: editing.body,
              comment: editing.comment,
              document,
              version: editing.version,
            }),
          ),
    Replying: (replying) =>
      replying.isSending || String.isEmpty(String.trim(replying.body))
        ? { model }
        : sending(
            UiStruct.evolve(replying, {
              isSending: () => true,
              maybeError: () => Option.none(),
              submission: () => submission,
            }),
            PostReply.make({
              body: replying.body,
              document,
              maybeClientId: retryKeyOf(replying),
              submission,
              thread: replying.thread,
            }),
          ),
    Starting: (starting) =>
      starting.isSending || String.isEmpty(String.trim(starting.body))
        ? { model }
        : sending(
            UiStruct.evolve(starting, {
              isSending: () => true,
              maybeError: () => Option.none(),
              submission: () => submission,
            }),
            PostThread.make({
              anchor: starting.anchor,
              body: starting.body,
              document,
              maybeClientId: retryKeyOf(starting),
              submission,
            }),
          ),
  });
};

/** A send that failed leaves the composer as it was, with the reason, ready to send again. */
const sendFailed = (composer: Composer, failure: CommentFailure): Composer =>
  Composer.match(composer, {
    Closed: () => composer,
    Editing: (editing) =>
      CommentFailure.match(failure, {
        // The person's text stays, beside the comment as it is now, and the next send is based on that.
        Stale: ({ current }) =>
          UiStruct.evolve(editing, {
            isSending: () => false,
            maybeError: () => Option.none(),
            maybeStale: () => Option.some(current),
            version: () => current.version,
          }),
        Refused: ({ message }) =>
          UiStruct.evolve(editing, {
            isSending: () => false,
            maybeError: () => Option.some(message),
          }),
      }),
    Replying: (replying) =>
      UiStruct.evolve(replying, {
        isSending: () => false,
        maybeError: () => Option.some(failureText(failure)),
      }),
    Starting: (starting) =>
      UiStruct.evolve(starting, {
        isSending: () => false,
        maybeError: () => Option.some(failureText(failure)),
      }),
  });

/**
 * A send of a new thread or a reply that failed keeps the text and the key it went with, beside
 * those of earlier failed sends, so sending any of those texts again is the same write: the room may
 * have written it and only its answer been lost.
 */
const keyKept = (composer: Composer, clientId: string): Composer =>
  Composer.match(composer, {
    Closed: () => composer,
    Editing: () => composer,
    Replying: (replying) =>
      UiStruct.evolve(replying, {
        retries: (retries) => retriesWith(retries, { body: replying.body, clientId }),
      }),
    Starting: (starting) =>
      UiStruct.evolve(starting, {
        retries: (retries) => retriesWith(retries, { body: starting.body, clientId }),
      }),
  });

/**
 * A thread held but whose anchor could not be checked against the revision shown, after a refresh
 * failed: its comments stay, without a quoted passage the newer revision may no longer hold, which
 * a reader who may not open older revisions would otherwise still see.
 */
const unverified = (thread: ThreadView): ThreadView =>
  UiStruct.evolve(thread, {
    anchor: (anchor) => UiStruct.evolve(anchor, { quote: () => null }),
    anchorState: (state) =>
      state.state === "changed" ? UiStruct.evolve(state, { original: () => null }) : state,
  });

/** A write of the person's own changed the threads: a list on its way may have been read before it. */
const written = (discussion: Discussion): Discussion =>
  UiStruct.evolve(discussion, { isOutdated: () => true });

/**
 * The threads asked for, or asked for again. `LoadThreads` is a switch, so the list on its way is
 * this one and nothing has changed since it was asked for; it is asked at the revision the reader
 * shows. Threads shown stay while it comes, and any other state is loading.
 */
export const threadsAsked = (
  hosted: HostedModel,
  discussion: Discussion,
  document: string,
): { readonly command: ReturnType<typeof LoadThreads.make>; readonly discussion: Discussion } => ({
  command: LoadThreads.make({ document }),
  discussion: UiStruct.evolve(discussion, {
    isOutdated: () => false,
    maybeRefreshError: () => Option.none(),
    maybeAsked: (asked) =>
      Option.orElse(
        Option.map(
          Option.filter(shownOf(hosted), ({ view }) => view.id === document),
          ({ view }) => view.current.prd,
        ),
        () => asked,
      ),
    threads: (threads) =>
      Threads.guards.Shown(threads) && threads.document === document
        ? threads
        : Threads.Loading({ document }),
  }),
});

/** The comment being edited, and the thread that holds it, when the model still has both. */
const editOf = (discussion: Discussion, comment: NoteId) =>
  Option.flatMap(threadWithComment(threadsOf(discussion), comment), (thread) =>
    Option.map(
      Array.findFirst(thread.comments, (each) => each.id === comment),
      (found) => ({ comment: found, thread }),
    ),
  );

/** What a Message of the discussion does. A fact the Model is no longer waiting for leaves it alone. */
export const discussionUpdated = (
  model: Model,
  hosted: HostedModel,
  message: DiscussionMessage,
): Return => {
  const { discussion } = hosted;
  const document = Option.map(shownOf(hosted), ({ view }) => view.id);
  const set = (next: Discussion, detail?: Option.Option<ReadonlyArray<DetailNode>>): Return => ({
    model: withDiscussion(model, hosted, next, detail),
  });
  const asking = (
    asked: ReturnType<typeof threadsAsked>,
    detail?: Option.Option<ReadonlyArray<DetailNode>>,
  ): Return => ({
    commands: [asked.command],
    model: withDiscussion(model, hosted, asked.discussion, detail),
  });
  return DiscussionMessage.match(message, {
    ChangedComposerBody: ({ body }) =>
      set(UiStruct.evolve(discussion, { composer: (composer) => bodyChanged(composer, body) })),
    ClickedCancelComposer: () =>
      Composer.guards.Starting(discussion.composer)
        ? set(UiStruct.evolve(discussion, { composer: () => Composer.Closed() }), Option.some([]))
        : set(UiStruct.evolve(discussion, { composer: () => Composer.Closed() })),
    ClickedCommentOnPassage: ({ section }) => startedOn(model, hosted, section, true),
    ClickedCommentOnSection: ({ section }) => startedOn(model, hosted, section, false),
    ClickedCopyComment: ({ id, path }) => ({
      commands: [CopyComment.make({ id, path })],
      model,
    }),
    ClickedEdit: ({ comment }) =>
      Option.match(
        Option.filter(editOf(discussion, comment), ({ comment: found }) =>
          Option.exists(
            Option.all({ account: Option.liftPredicate(hosted.account, Account.guards.SignedIn) }),
            ({ account }) =>
              found.author.principal.kind === "user" &&
              found.author.principal.userId === account.me.user.id,
          ),
        ),
        {
          onNone: () => ({ model }),
          onSome: ({ comment: found, thread }) =>
            set(
              UiStruct.evolve(discussion, {
                composer: () =>
                  Composer.Editing({
                    body: found.body,
                    comment: found.id,
                    isSending: false,
                    maybeError: Option.none(),
                    maybeStale: Option.none(),
                    thread: thread.root,
                    version: found.version,
                  }),
              }),
            ),
        },
      ),
    ClickedReopen: ({ thread }) =>
      Option.match(document, {
        onNone: () => ({ model }),
        onSome: (id) => ({
          commands: [PostResolved.make({ document: id, isResolved: false, thread })],
          model: withDiscussion(
            model,
            hosted,
            UiStruct.evolve(discussion, {
              maybeRefusal: () => Option.none(),
              maybeResolving: () => Option.some(thread),
            }),
          ),
        }),
      }),
    ClickedReply: ({ thread }) =>
      set(
        UiStruct.evolve(discussion, {
          composer: () =>
            Composer.Replying({
              body: "",
              isSending: false,
              maybeError: Option.none(),
              retries: [],
              submission: 0,
              thread,
            }),
        }),
      ),
    ClickedResolve: ({ thread }) =>
      Option.match(document, {
        onNone: () => ({ model }),
        onSome: (id) => ({
          commands: [PostResolved.make({ document: id, isResolved: true, thread })],
          model: withDiscussion(
            model,
            hosted,
            UiStruct.evolve(discussion, {
              maybeRefusal: () => Option.none(),
              maybeResolving: () => Option.some(thread),
            }),
          ),
        }),
      }),
    ClickedRetryThreads: () =>
      Threads.guards.Failed(discussion.threads) ||
      (Threads.guards.Shown(discussion.threads) && Option.isSome(discussion.maybeRefreshError))
        ? retried(model, hosted, discussion.threads.document)
        : { model },
    ClickedThread: ({ thread }) => threadOpened(model, hosted, thread),
    CompletedCopyComment: ({ id, isCopied }) =>
      set(
        UiStruct.evolve(discussion, {
          maybeCopied: () => (isCopied ? Option.some(id) : Option.none()),
        }),
      ),
    SettledEdit: ({ comment, result }) =>
      Composer.guards.Editing(discussion.composer) &&
      discussion.composer.comment === comment &&
      discussion.composer.isSending
        ? Result.match(result, {
            onFailure: (failure) =>
              set(
                UiStruct.evolve(discussion, {
                  composer: (composer) => sendFailed(composer, failure),
                }),
              ),
            onSuccess: (edited) =>
              set(
                UiStruct.evolve(written(discussion), {
                  composer: () => Composer.Closed(),
                  threads: (threads) =>
                    Threads.guards.Shown(threads)
                      ? Threads.Shown({
                          document: threads.document,
                          threads: Array.map(threads.threads, (thread) =>
                            thread.root === edited.thread
                              ? commentReplaced(thread, edited)
                              : thread,
                          ),
                        })
                      : threads,
                }),
              ),
          })
        : { model },
    SettledLoadThreads: ({ document: loaded, result }) =>
      (Threads.guards.Loading(discussion.threads) || Threads.guards.Shown(discussion.threads)) &&
      discussion.threads.document === loaded
        ? Result.match(result, {
            // A first load that fails says so in place of the threads. A reload that fails keeps the
            // threads shown, which the room's messages keep current, and says so beside them: they
            // may be of an older revision. Try again asks again either way.
            onFailure: (error) =>
              set(
                UiStruct.evolve(discussion, {
                  isOutdated: () => false,
                  maybeRefreshError: () =>
                    Threads.guards.Shown(discussion.threads) ? Option.some(error) : Option.none(),
                  threads: (threads) =>
                    Threads.guards.Shown(threads)
                      ? Threads.Shown({
                          document: threads.document,
                          threads: Array.map(threads.threads, unverified),
                        })
                      : Threads.Failed({ document: loaded, error }),
                }),
              ),
            onSuccess: (threads) =>
              // The threads changed while this list was on its way: ask again for one that has the
              // change, and keep the threads shown, which the room's messages keep current, meanwhile.
              discussion.isOutdated
                ? asking(threadsAsked(hosted, discussion, loaded))
                : set(
                    UiStruct.evolve(discussion, {
                      threads: () => Threads.Shown({ document: loaded, threads }),
                    }),
                  ),
          })
        : { model },
    // A reply that was written joins its thread whichever composer is open: only the send it
    // answers is closed by it, or told it failed.
    SettledReply: ({ clientId, result, submission, thread }) => {
      const isAwaited =
        Composer.guards.Replying(discussion.composer) &&
        discussion.composer.thread === thread &&
        discussion.composer.isSending &&
        discussion.composer.submission === submission;
      return Result.match(result, {
        onFailure: (failure) =>
          isAwaited
            ? set(
                UiStruct.evolve(discussion, {
                  composer: (composer) => keyKept(sendFailed(composer, failure), clientId),
                }),
              )
            : { model },
        onSuccess: (reply) =>
          set(
            UiStruct.evolve(written(discussion), {
              composer: (composer) => (isAwaited ? Composer.Closed() : composer),
              threads: (threads) =>
                Threads.guards.Shown(threads)
                  ? Threads.Shown({
                      document: threads.document,
                      threads: Array.map(threads.threads, (each) =>
                        each.root === thread ? commentAdded(each, reply) : each,
                      ),
                    })
                  : threads,
            }),
          ),
      });
    },
    SettledSetResolved: ({ result, thread }) =>
      Option.contains(discussion.maybeResolving, thread)
        ? Result.match(result, {
            onFailure: (failure) =>
              set(
                UiStruct.evolve(discussion, {
                  maybeRefusal: () =>
                    Option.map(threadOf(discussion, thread), ({ status }) => ({
                      message: failureText(failure),
                      status,
                      thread,
                    })),
                  maybeResolving: () => Option.none(),
                }),
              ),
            onSuccess: (resolved) =>
              set(
                UiStruct.evolve(
                  threadsResolved(
                    written(discussion),
                    Threads.guards.Shown(discussion.threads) ? discussion.threads.document : "",
                    resolved,
                  ),
                  { maybeResolving: () => Option.none() },
                ),
              ),
          })
        : { model },
    SettledStart: ({ anchor: sent, clientId, result, submission }) =>
      Option.match(
        Option.filter(
          Option.liftPredicate(discussion.composer, Composer.guards.Starting),
          (starting) =>
            starting.isSending &&
            starting.submission === submission &&
            sameAnchor(starting.anchor, sent),
        ),
        {
          onNone: () => ({ model }),
          onSome: ({ anchor }) =>
            Result.match(result, {
              onFailure: (failure) =>
                set(
                  UiStruct.evolve(discussion, {
                    composer: (composer) => keyKept(sendFailed(composer, failure), clientId),
                  }),
                ),
              onSuccess: (comment) => {
                // Shown threads take the new one at once; a list on its way is asked for again,
                // since it may have been read before the thread was; a list that failed is asked for.
                const started = UiStruct.evolve(written(discussion), {
                  composer: () => Composer.Closed(),
                  threads: (threads) =>
                    Threads.guards.Shown(threads)
                      ? Threads.Shown({
                          document: threads.document,
                          threads: threadStarted(threads.threads, startedThread(anchor, comment)),
                        })
                      : threads,
                });
                return Threads.guards.Failed(started.threads)
                  ? asking(
                      threadsAsked(hosted, started, started.threads.document),
                      onThread(comment.thread),
                    )
                  : set(started, onThread(comment.thread));
              },
            }),
        },
      ),
    SubmittedComposer: () =>
      Option.match(
        Option.map(
          Option.filter(shownOf(hosted), ({ view }) => canCommentOn(hosted, view)),
          ({ view }) => view.id,
        ),
        {
          // Access that dropped to read since the composer opened leaves the draft where it is.
          onNone: () => ({ model }),
          onSome: (id) => submitted(model, hosted, id),
        },
      ),
  });
};

// AFTER EVERY UPDATE

/** The comment an address names, for the PRD the route is at. */
const noteOfRoute = (hosted: HostedModel): Option.Option<string> =>
  Option.flatMap(Option.filter(hosted.maybeRoute, HostedRoute.guards.Reader), (route) =>
    noteOfSteps(route.params["*"]),
  );

/**
 * After any update: the threads are asked for when the reader shows a PRD and none are held for it,
 * and dropped, with the panel they were open in, when it shows none. A `/note/<id>` address opens the
 * thread that holds the comment once the threads are here, and only once for that address.
 */
export const discussionFollowed = (returned: Return): Return =>
  Option.match(returned.model.maybeHosted, {
    onNone: () => returned,
    onSome: (hosted) => {
      const { discussion } = hosted;
      const reset = (next: Discussion, commands: NonNullable<Return["commands"]>): Return => ({
        commands: Array.appendAll(
          Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []),
          commands,
        ),
        model: withDiscussion(returned.model, hosted, next, Option.some([])),
      });
      return Option.match(shownOf(hosted), {
        onNone: () =>
          Threads.guards.Idle(discussion.threads) ? returned : reset(NO_DISCUSSION, []),
        onSome: ({ view }) => {
          const heldFor = Threads.match(discussion.threads, {
            Failed: ({ document }) => Option.some(document),
            Idle: () => Option.none<string>(),
            Loading: ({ document }) => Option.some(document),
            Shown: ({ document }) => Option.some(document),
          });
          if (!Option.contains(heldFor, view.id)) {
            const asked = threadsAsked(hosted, NO_DISCUSSION, view.id);
            return reset(asked.discussion, [asked.command]);
          }
          // The PRD changed since the threads were asked for: a thread whose passage changed says so.
          if (
            Threads.guards.Shown(discussion.threads) &&
            !Option.contains(discussion.maybeAsked, view.current.prd)
          ) {
            const asked = threadsAsked(hosted, discussion, view.id);
            return {
              commands: Array.append(
                Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []),
                asked.command,
              ),
              model: withDiscussion(returned.model, hosted, asked.discussion),
            };
          }
          // A comment that is in none of the threads yet may come over the room later: it is
          // followed only once a thread holds it.
          return Option.match(
            Option.flatMap(
              Option.filter(
                Option.all({
                  note: noteOfRoute(hosted),
                  threads: Option.liftPredicate(discussion.threads, Threads.guards.Shown),
                }),
                ({ note }) => !Option.contains(discussion.maybeFollowed, note),
              ),
              ({ note, threads }) =>
                Option.map(threadWithComment(threads.threads, note), ({ root }) => ({
                  note,
                  root,
                })),
            ),
            {
              onNone: () => returned,
              onSome: ({ note, root }) =>
                UiStruct.evolve(returned, {
                  model: () =>
                    withDiscussion(
                      returned.model,
                      hosted,
                      UiStruct.evolve(discussion, { maybeFollowed: () => Option.some(note) }),
                      onThread(root),
                    ),
                }),
            },
          );
        },
      });
    },
  });

/** The threads asked for again, after a failed load. */
const retried = (model: Model, hosted: HostedModel, document: string): Return => {
  const asked = threadsAsked(hosted, hosted.discussion, document);
  return { commands: [asked.command], model: withDiscussion(model, hosted, asked.discussion) };
};

/** The thread with this root, in the threads the model holds. */
export const threadOf = (discussion: Discussion, root: string) =>
  threadWithRoot(threadsOf(discussion), root);
