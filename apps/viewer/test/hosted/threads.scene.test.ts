import { NoteId, SectionId } from "@prddd/contract";
import {
  Anchor,
  Comment,
  DocumentView,
  Revision,
  RevisionBody,
  RoomMessage,
  ThreadView,
} from "@prddd/contract/hosted";
import { Subscription } from "@effect/ui";
import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Option, Result, Schema, String, Struct } from "effect";
import { expect, vi } from "vitest";

import { Viewer } from "../../src/app.ts";
import { DocumentsMessage } from "../../src/hosted/directory.ts";
import { CommentFailure, DiscussionMessage } from "../../src/hosted/discussion.ts";
import {
  CopyComment,
  LoadThreads,
  PostEdit,
  PostReply,
  PostResolved,
  PostThread,
  discussionMessage,
} from "../../src/hosted/discussionUpdate.ts";
import type { LinkFacts } from "../../src/hosted/docLinks.ts";
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadDocument, documentsMessage } from "../../src/hosted/documents.ts";
import { LoadHistory, historyMessage } from "../../src/hosted/history.ts";
import { HistoryMessage } from "../../src/hosted/historyModel.ts";
import {
  LoadRoomState,
  RefreshDocument,
  WaitToReconnect,
  liveMessage,
} from "../../src/hosted/live.ts";
import { LiveMessage, RoomState } from "../../src/hosted/liveModel.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { PushUrl } from "../../src/route.ts";
import { UrlRequest, urlFromString } from "../../src/url.ts";
import {
  byRole,
  containing,
  data,
  inside,
  prdScrolledTo,
  sent,
  type ViewerSteps,
} from "../fixtures.ts";
import {
  NO_LINK_FACTS,
  PERSONAL,
  docLinksLoaded,
  documentOf,
  inHostedBuild,
  meOf,
  signedIn,
  signedOut,
  threadsLoaded,
  viewOf,
} from "./support.ts";

// Comment threads in the reader (spec.hosted-launch.comments-in-the-reader): a person selects a
// passage and starts a thread, a teammate's reply and resolve arrive over the room's socket, each
// comment has its own link, and a thread whose passage was edited is still there with a note.
// The server's routes are not built here: each Command is answered the way the spec gives its route.

const DOC = documentOf("doc_cccccccccccc", "Roadmap");
const PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`;
const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version, then the second.\n";
const QUOTE = "first version";
const FIRST_SECTION = Option.getOrThrow(Schema.decodeUnknownOption(SectionId)("prd.roadmap"));
const GOAL = SectionId.make("prd.goal");

const ADA = { name: "Ada", principal: { kind: "user", userId: "u_ada" } };
const BO = { name: "Bo", principal: { kind: "user", userId: "u_bo" } };

const ROOT = NoteId.make("n_aaaaaaaa");
const REPLY = NoteId.make("n_bbbbbbbb");

const commentOf = (
  id: string,
  author: typeof ADA,
  body: string,
  extra: Readonly<Record<string, unknown>> = {},
) =>
  Struct.assign(
    {
      at: "2026-11-05T10:00:00.000Z",
      author,
      body,
      editedAt: null,
      id,
      thread: ROOT,
      version: 1,
    },
    extra,
  );

const ANCHOR = {
  document: DOC.id,
  on: "prd",
  quote: QUOTE,
  revision: "rev_aaaaaaaaaaaa",
  section: "prd.goal",
};

const threadOf = (
  comments: ReadonlyArray<ReturnType<typeof commentOf>>,
  extra: Readonly<Record<string, unknown>> = {},
) =>
  Schema.decodeUnknownSync(ThreadView)(
    Struct.assign(
      {
        anchor: ANCHOR,
        anchorState: { state: "attached" },
        comments,
        resolvedAt: null,
        resolvedBy: null,
        root: ROOT,
        status: "open",
      },
      extra,
    ),
  );

const decodeComment = Schema.decodeUnknownSync(Comment);
const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);

const socket = Subscription.keyOf("live", [DOC.id, 0]);

/** A thread the room sent: the PRD's room announces each change to a thread whole. */
const threadSent = (thread: ReturnType<typeof threadOf>, seq: number) =>
  liveMessage(
    LiveMessage.ReceivedRoomMessage({
      connection: 0,
      document: DOC.id,
      message: decodeRoomMessage({
        seq,
        thread: Schema.encodeSync(ThreadView)(thread),
        type: "thread",
      }),
    }),
  );

const remembered = (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id: PERSONAL.id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** Ada opens the PRD with `access`; its threads are still on their way. */
const opening = (
  access: string,
  path = PATH,
  markdown = MARKDOWN,
  links: LinkFacts = NO_LINK_FACTS,
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: urlFromString(`https://prddd.test${path}`),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
    remembered(s);
    s.resolve(
      LoadDocument.make({ document: DOC.id }),
      documentsMessage(
        DocumentsMessage.SettledLoadDocument({
          document: DOC.id,
          result: Result.succeed(viewOf(DOC, markdown, access)),
        }),
      ),
    );
    s.resolve(
      LoadDocLinks.make({ document: DOC.id }),
      docLinksLoaded(DOC.id, Result.succeed(links)),
    );
    s.pipe(prdScrolledTo(FIRST_SECTION));
    return s;
  });

/** Ada opens the PRD with `access`, and the threads it holds are `threads`. */
const reading = (
  access: string,
  threads: ReadonlyArray<ReturnType<typeof threadOf>> = [],
  path = PATH,
  markdown = MARKDOWN,
  links: LinkFacts = NO_LINK_FACTS,
) =>
  Effect.gen(function* () {
    const s = yield* opening(access, path, markdown, links);
    s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id, threads));
    return s;
  });

const stateSent = (s: ViewerSteps) => {
  s.subscription(
    socket,
    liveMessage(LiveMessage.OpenedSocket({ connection: 0, document: DOC.id })),
  );
  s.resolve(
    LoadRoomState.make({ document: DOC.id }),
    liveMessage(
      LiveMessage.SettledLoadState({
        document: DOC.id,
        result: Result.succeed(Schema.decodeUnknownSync(RoomState)({ revisions: [], seq: 1 })),
      }),
    ),
  );
};

const thread = (root: string) => data("thread-open", root);
const composerField = byRole("textbox", { name: "Your comment" });
const replyField = byRole("textbox", { name: "Your reply" });
const mark = inside(data("prd-pane"), data("thread"));
const decodeAnchor = Schema.decodeUnknownSync(Anchor);
const settledStart = (comment: ReturnType<typeof commentOf>, submission = 1) =>
  discussionMessage(
    DiscussionMessage.SettledStart({
      anchor: decodeAnchor(ANCHOR),
      clientId: "cl_first",
      result: Result.succeed(decodeComment(comment)),
      submission,
    }),
  );

it.effect(
  "a commenter selects a passage, starts a thread, and a teammate replies and resolves it",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading("comment");
        stateSent(s);
        s.expect(data("comment-passage")).toBeAbsent();
        s.expect(mark).toBeAbsent();
        s.subscription("selection", Message.SelectedPassage({ quote: QUOTE, section: GOAL }));
        s.click(byRole("button", { name: "Comment on selection" }));
        // The composer is open on the passage, which it quotes.
        s.expect(data("thread-quote")).toHaveText(QUOTE);
        s.type(composerField, "Is this the right order?");
        s.click(byRole("button", { name: "Send" }));
        const first = commentOf(ROOT, ADA, "Is this the right order?");
        s.resolve(
          PostThread.make({
            anchor: decodeAnchor(ANCHOR),
            body: "Is this the right order?",
            document: DOC.id,
            maybeClientId: Option.none(),
            submission: 1,
          }),
          settledStart(first),
        );
        // The thread opens with its author, and the passage is marked in the PRD.
        s.expect(data("comment", ROOT)).toHaveText(containing("Ada"));
        s.expect(data("comment", ROOT)).toHaveText(containing("Is this the right order?"));
        s.expect(data("thread-status", "open")).toExist();
        s.expect(mark).toHaveText(QUOTE);
        // A teammate replies, then resolves it: both reach this reader through the room.
        const replied = threadOf([first, commentOf(REPLY, BO, "Yes, ship it.")]);
        s.subscription(socket, threadSent(replied, 2));
        s.expect(data("comment", REPLY)).toHaveText(containing("Bo"));
        s.expect(data("comment", REPLY)).toHaveText(containing("Yes, ship it."));
        // The heading's button is one thread, so it names who started it, not its two comments.
        s.expect(thread(ROOT)).toHaveText("◆ Ada");
        s.subscription(
          socket,
          threadSent(
            threadOf([first, commentOf(REPLY, BO, "Yes, ship it.")], {
              resolvedAt: "2026-11-05T11:00:00.000Z",
              resolvedBy: BO,
              status: "resolved",
            }),
            3,
          ),
        );
        s.expect(data("thread-status", "resolved")).toHaveText(containing("Resolved by Bo"));
        // A resolved thread no longer marks the passage.
        s.expect(mark).toBeAbsent();
        s.expect(byRole("button", { name: "Reopen" })).toExist();
      }),
    ),
);

it.effect("a commenter replies to a teammate's thread and resolves it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const theirs = commentOf(ROOT, BO, "Why this order?");
      const s = yield* reading("comment", [threadOf([theirs])]);
      s.click(thread(ROOT));
      s.expect(data("comment", ROOT)).toHaveText(containing("Bo"));
      // Bo's comment is not Ada's: it has no Edit.
      s.expect(byRole("button", { name: "Edit" })).toBeAbsent();
      s.click(byRole("button", { name: "Reply" }));
      s.type(replyField, "Because of the dates.");
      s.click(byRole("button", { name: "Send" }));
      const reply = commentOf(REPLY, ADA, "Because of the dates.");
      s.resolve(
        PostReply.make({
          body: "Because of the dates.",
          document: DOC.id,
          maybeClientId: Option.none(),
          submission: 1,
          thread: ROOT,
        }),
        discussionMessage(
          DiscussionMessage.SettledReply({
            clientId: "cl_reply",
            result: Result.succeed(decodeComment(reply)),
            submission: 1,
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("comment", REPLY)).toHaveText(containing("Ada"));
      s.click(byRole("button", { name: "Resolve" }));
      s.resolve(
        PostResolved.make({ document: DOC.id, isResolved: true, thread: ROOT }),
        discussionMessage(
          DiscussionMessage.SettledSetResolved({
            result: Result.succeed(
              threadOf([theirs, reply], {
                resolvedAt: "2026-11-05T11:00:00.000Z",
                resolvedBy: ADA,
                status: "resolved",
              }),
            ),
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("thread-status", "resolved")).toHaveText(containing("Resolved by Ada"));
    }),
  ),
);

it.effect("a refused reply says why and keeps what was typed", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment", [threadOf([commentOf(ROOT, BO, "Why?")])]);
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Reply" }));
      s.type(replyField, "Because.");
      s.click(byRole("button", { name: "Send" }));
      s.resolve(
        PostReply.make({
          body: "Because.",
          document: DOC.id,
          maybeClientId: Option.none(),
          submission: 1,
          thread: ROOT,
        }),
        discussionMessage(
          DiscussionMessage.SettledReply({
            clientId: "cl_reply",
            result: Result.fail(CommentFailure.Refused({ message: "You can only read this PRD." })),
            submission: 1,
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("composer-error")).toHaveText("You can only read this PRD.");
      s.expect(replyField).toHaveValue("Because.");
    }),
  ),
);

it.effect("an edit someone else changed first shows their text beside the author's", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const mine = commentOf(ROOT, ADA, "Draft.");
      const s = yield* reading("comment", [threadOf([mine])]);
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Edit" }));
      s.type(byRole("textbox", { name: "Your edit" }), "Better.");
      s.click(byRole("button", { name: "Send" }));
      const current = decodeComment(commentOf(ROOT, ADA, "Edited elsewhere.", { version: 2 }));
      s.resolve(
        PostEdit.make({ body: "Better.", comment: ROOT, document: DOC.id, version: 1 }),
        discussionMessage(
          DiscussionMessage.SettledEdit({
            comment: ROOT,
            result: Result.fail(CommentFailure.Stale({ current })),
          }),
        ),
      );
      s.expect(data("stale-comment")).toHaveText(containing("Edited elsewhere."));
      s.expect(byRole("textbox", { name: "Your edit" })).toHaveValue("Better.");
    }),
  ),
);

it.effect("each comment has its own link, which opens it and shows its author", () =>
  inHostedBuild(
    Effect.gen(function* () {
      vi.stubGlobal("location", new URL("https://prddd.test/"));
      const theirs = commentOf(ROOT, BO, "Why this order?");
      const reply = commentOf(REPLY, ADA, "Because of the dates.");
      const s = yield* reading("comment", [threadOf([theirs, reply])]);
      s.click(thread(ROOT));
      s.click(inside(data("comment", REPLY), data("copy-comment", REPLY)));
      s.resolve(
        CopyComment.make({ id: REPLY, path: `${PATH}/note/${REPLY}` }),
        discussionMessage(DiscussionMessage.CompletedCopyComment({ id: REPLY, isCopied: true })),
      );
      s.expect(data("copy-comment", REPLY)).toHaveText("copied");
    }),
  ),
);

it.effect("the address of a comment opens its thread once the threads are here", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const theirs = commentOf(ROOT, BO, "Why this order?");
      const reply = commentOf(REPLY, ADA, "Because of the dates.");
      const s = yield* reading("comment", [threadOf([theirs, reply])], `${PATH}/note/${REPLY}`);
      s.expect(data("comment", REPLY)).toHaveText(containing("Ada"));
      s.expect(data("comment", ROOT)).toHaveText(containing("Bo"));
    }),
  ),
);

it.effect(
  "an edited passage keeps its thread, with a note, and the original only for who may read it",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const changed = (original: unknown) =>
          threadOf([commentOf(ROOT, BO, "Is this still true?")], {
            anchorState: { original, reason: "passage-changed", state: "changed" },
          });
        const readable = yield* reading("comment", [
          changed({ quote: QUOTE, sectionTitle: "Goal" }),
        ]);
        // The passage's words are not in the PRD any more, so nothing in the text is marked.
        readable.expect(mark).toBeAbsent();
        readable.click(thread(ROOT));
        readable.expect(data("anchor-changed", "passage-changed")).toExist();
        readable.expect(data("original-quote")).toHaveText(QUOTE);
        readable.expect(data("comment", ROOT)).toHaveText(containing("Is this still true?"));
        const unreadable = yield* reading("comment", [changed(null)]);
        unreadable.click(thread(ROOT));
        unreadable.expect(data("anchor-changed", "passage-changed")).toExist();
        unreadable.expect(data("original-quote")).toBeAbsent();
        unreadable.expect(data("thread-quote")).toBeAbsent();
        unreadable.expect(data("comment", ROOT)).toHaveText(containing("Is this still true?"));
      }),
    ),
);

it.effect(
  "a visitor who may only read sees the thread and is asked to sign in, with no Reply",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, {
          maybeUrl: urlFromString(`https://prddd.test${PATH}`),
        });
        s.resolve(LoadMe, signedOut([]));
        s.resolve(
          LoadDocument.make({ document: DOC.id }),
          documentsMessage(
            DocumentsMessage.SettledLoadDocument({
              document: DOC.id,
              result: Result.succeed(viewOf(DOC, MARKDOWN, "read")),
            }),
          ),
        );
        s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
        s.resolve(
          LoadThreads.make({ document: DOC.id }),
          threadsLoaded(DOC.id, [threadOf([commentOf(ROOT, BO, "Why this order?")])]),
        );
        s.pipe(prdScrolledTo(FIRST_SECTION));
        s.expect(byRole("button", { name: "Comment" })).toBeAbsent();
        s.click(thread(ROOT));
        s.expect(data("comment", ROOT)).toHaveText(containing("Bo"));
        s.expect(byRole("button", { name: "Reply" })).toBeAbsent();
        s.expect(byRole("button", { name: "Sign in to comment" })).toExist();
      }),
    ),
);

/** A message the room sent, as the subscription delivers it. */
const roomSent = (message: unknown) =>
  liveMessage(
    LiveMessage.ReceivedRoomMessage({
      connection: 0,
      document: DOC.id,
      message: decodeRoomMessage(message),
    }),
  );

const NEWER_REVISION = "rev_bbbbbbbbbbbb";

/** Bo saves a newer revision, which the room announces as `seq` and the reader then shows. */
const newerSaved = (s: ViewerSteps, seq: number) => {
  s.subscription(
    socket,
    roomSent({
      revision: {
        at: "2026-11-06T10:00:00.000Z",
        author: BO,
        bytes: 10,
        documentId: DOC.id,
        hash: String.repeat(64)("a"),
        id: NEWER_REVISION,
        kind: "prd",
        number: 2,
        parent: null,
        restoredFrom: null,
      },
      seq,
      type: "revision",
    }),
  );
  const newer = Schema.decodeUnknownSync(DocumentView)(
    Struct.assign(
      Schema.encodeSync(DocumentView)(viewOf(DOC, "# Roadmap\n\n## Goal\n\nShip it.\n", "comment")),
      { current: { prd: NEWER_REVISION, spec: null } },
    ),
  );
  s.resolve(
    RefreshDocument.make({ document: DOC.id }),
    liveMessage(LiveMessage.SettledRefresh({ document: DOC.id, result: Result.succeed(newer) })),
  );
};

it.effect(
  "a revision someone else saved asks for the threads again, and a changed passage says so",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading("comment", [
          threadOf([commentOf(ROOT, BO, "Is this still true?")]),
        ]);
        stateSent(s);
        s.expect(mark).toHaveText(QUOTE);
        newerSaved(s, 2);
        s.resolve(
          LoadThreads.make({ document: DOC.id }),
          threadsLoaded(DOC.id, [
            threadOf([commentOf(ROOT, BO, "Is this still true?")], {
              anchorState: {
                original: { quote: QUOTE, sectionTitle: "Goal" },
                reason: "passage-changed",
                state: "changed",
              },
            }),
          ]),
        );
        s.expect(mark).toBeAbsent();
        s.click(thread(ROOT));
        s.expect(data("anchor-changed", "passage-changed")).toExist();
      }),
    ),
);

it.effect("a resolve that answers after a reply came over the room keeps the reply", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const theirs = commentOf(ROOT, BO, "Why this order?");
      const s = yield* reading("comment", [threadOf([theirs])]);
      stateSent(s);
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Resolve" }));
      s.keepPending(PostResolved.make({ document: DOC.id, isResolved: true, thread: ROOT }));
      const reply = commentOf(REPLY, BO, "Never mind.");
      s.subscription(socket, threadSent(threadOf([theirs, reply]), 2));
      s.resolve(
        PostResolved.make({ document: DOC.id, isResolved: true, thread: ROOT }),
        discussionMessage(
          DiscussionMessage.SettledSetResolved({
            result: Result.succeed(
              threadOf([theirs], {
                resolvedAt: "2026-11-05T11:00:00.000Z",
                resolvedBy: ADA,
                status: "resolved",
              }),
            ),
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("thread-status", "resolved")).toHaveText(containing("Resolved by Ada"));
      s.expect(data("comment", REPLY)).toHaveText(containing("Never mind."));
    }),
  ),
);

it.effect(
  "an answer for a thread started from another passage does not settle the open composer",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading("comment");
        s.subscription("selection", Message.SelectedPassage({ quote: QUOTE, section: GOAL }));
        s.click(byRole("button", { name: "Comment on selection" }));
        s.type(composerField, "Second thought.");
        s.click(byRole("button", { name: "Send" }));
        const other = decodeAnchor(
          Struct.assign(ANCHOR, { quote: "second", section: "prd.roadmap" }),
        );
        s.resolve(
          PostThread.make({
            anchor: decodeAnchor(ANCHOR),
            body: "Second thought.",
            document: DOC.id,
            maybeClientId: Option.none(),
            submission: 1,
          }),
          discussionMessage(
            DiscussionMessage.SettledStart({
              anchor: other,
              clientId: "cl_first",
              result: Result.succeed(decodeComment(commentOf(ROOT, ADA, "Elsewhere."))),
              submission: 1,
            }),
          ),
        );
        // The composer is still sending, and still holds its text.
        s.expect(composerField).toHaveValue("Second thought.");
      }),
    ),
);

it.effect(
  "a PRD that starts with no heading is commented on as a whole, not by the title the reader made up",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, {
          maybeUrl: urlFromString(`https://prddd.test${PATH}`),
        });
        s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
        remembered(s);
        s.resolve(
          LoadDocument.make({ document: DOC.id }),
          documentsMessage(
            DocumentsMessage.SettledLoadDocument({
              document: DOC.id,
              result: Result.succeed(viewOf(DOC, "Just prose, with no heading.\n", "comment")),
            }),
          ),
        );
        s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
        s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
        s.pipe(prdScrolledTo("prd.roadmap"));
        s.click(byRole("button", { name: "Comment" }));
        s.type(composerField, "Where is the title?");
        s.click(byRole("button", { name: "Send" }));
        s.resolve(
          PostThread.make({
            anchor: decodeAnchor(Struct.assign(ANCHOR, { quote: null, section: null })),
            body: "Where is the title?",
            document: DOC.id,
            maybeClientId: Option.none(),
            submission: 1,
          }),
          discussionMessage(
            DiscussionMessage.SettledStart({
              anchor: decodeAnchor(Struct.assign(ANCHOR, { quote: null, section: null })),
              clientId: "cl_first",
              result: Result.succeed(decodeComment(commentOf(ROOT, ADA, "Where is the title?"))),
              submission: 1,
            }),
          ),
        );
        s.expect(data("comment", ROOT)).toHaveText(containing("Where is the title?"));
      }),
    ),
);

it.effect(
  "access that drops to read while a comment is being written leaves the draft and disables Send",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading("comment");
        stateSent(s);
        s.subscription("selection", Message.SelectedPassage({ quote: QUOTE, section: GOAL }));
        s.click(byRole("button", { name: "Comment on selection" }));
        s.type(composerField, "Half written.");
        s.subscription(socket, roomSent({ access: "read", type: "access" }));
        s.expect(composerField).toHaveValue("Half written.");
        s.expect(byRole("button", { name: "Send" })).toBeDisabled();
      }),
    ),
);

it.effect("threads that did not load say so outside the panel, and Try again asks for them", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, {
        maybeUrl: urlFromString(`https://prddd.test${PATH}`),
      });
      s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
      remembered(s);
      s.resolve(
        LoadDocument.make({ document: DOC.id }),
        documentsMessage(
          DocumentsMessage.SettledLoadDocument({
            document: DOC.id,
            result: Result.succeed(viewOf(DOC, MARKDOWN, "comment")),
          }),
        ),
      );
      s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [], Result.fail("HTTP 500")),
      );
      s.pipe(prdScrolledTo(FIRST_SECTION));
      s.expect(data("threads-failed")).toHaveText(containing("HTTP 500"));
      s.click(byRole("button", { name: "Try again" }));
      s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
      s.expect(data("threads-failed")).toBeAbsent();
    }),
  ),
);

const QUESTION = "Is this the right order?";

/** Ada writes a new thread on the passage and sends it. */
const threadSentByAda = (s: ViewerSteps) => {
  s.subscription("selection", Message.SelectedPassage({ quote: QUOTE, section: GOAL }));
  s.click(byRole("button", { name: "Comment on selection" }));
  s.type(composerField, QUESTION);
  s.click(byRole("button", { name: "Send" }));
};

const postedThread = (maybeClientId: Option.Option<string>, submission = 1) =>
  PostThread.make({
    anchor: decodeAnchor(ANCHOR),
    body: QUESTION,
    document: DOC.id,
    maybeClientId,
    submission,
  });

const LOST = CommentFailure.Refused({ message: "Failed to fetch" });

it.effect("a thread sent again after its answer was lost goes with the same key", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment");
      threadSentByAda(s);
      s.resolve(
        postedThread(Option.none()),
        discussionMessage(
          DiscussionMessage.SettledStart({
            anchor: decodeAnchor(ANCHOR),
            clientId: "cl_first",
            result: Result.fail(LOST),
            submission: 1,
          }),
        ),
      );
      s.expect(data("composer-error")).toHaveText("Failed to fetch");
      s.click(byRole("button", { name: "Send" }));
      // The room may have written the first send: with its key, it answers with that thread.
      s.resolve(
        postedThread(Option.some("cl_first"), 2),
        settledStart(commentOf(ROOT, ADA, QUESTION), 2),
      );
      s.expect(data("comment", ROOT)).toHaveText(containing(QUESTION));
    }),
  ),
);

it.effect("a reply sent again after its answer was lost goes with the same key", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment", [threadOf([commentOf(ROOT, BO, "Why?")])]);
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Reply" }));
      s.type(replyField, "Because.");
      s.click(byRole("button", { name: "Send" }));
      const posted = (maybeClientId: Option.Option<string>, submission: number) =>
        PostReply.make({
          body: "Because.",
          document: DOC.id,
          maybeClientId,
          submission,
          thread: ROOT,
        });
      s.resolve(
        posted(Option.none(), 1),
        discussionMessage(
          DiscussionMessage.SettledReply({
            clientId: "cl_reply",
            result: Result.fail(LOST),
            submission: 1,
            thread: ROOT,
          }),
        ),
      );
      s.click(byRole("button", { name: "Send" }));
      s.resolve(
        posted(Option.some("cl_reply"), 2),
        discussionMessage(
          DiscussionMessage.SettledReply({
            clientId: "cl_reply",
            result: Result.succeed(decodeComment(commentOf(REPLY, ADA, "Because."))),
            submission: 2,
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("comment", REPLY)).toHaveText(containing("Because."));
    }),
  ),
);

it.effect("a thread started while the threads load is in the list once it lands", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opening("comment");
      threadSentByAda(s);
      const first = commentOf(ROOT, ADA, QUESTION);
      s.resolve(postedThread(Option.none()), settledStart(first));
      // The list was read before the thread was written, so it is asked for again.
      s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id, []));
      s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id, [threadOf([first])]));
      s.expect(data("comment", ROOT)).toHaveText(containing(QUESTION));
      s.expect(mark).toHaveText(QUOTE);
    }),
  ),
);

it.effect("a thread started after the threads failed to load asks for them again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opening("comment");
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [], Result.fail("HTTP 500")),
      );
      threadSentByAda(s);
      const first = commentOf(ROOT, ADA, QUESTION);
      s.resolve(postedThread(Option.none()), settledStart(first));
      s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id, [threadOf([first])]));
      s.expect(data("threads-failed")).toBeAbsent();
      s.expect(data("comment", ROOT)).toHaveText(containing(QUESTION));
    }),
  ),
);

it.effect("a reply that comes over the room while the threads are asked for again stays", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const theirs = commentOf(ROOT, BO, "Is this still true?");
      const s = yield* reading("comment", [threadOf([theirs])]);
      stateSent(s);
      s.click(thread(ROOT));
      newerSaved(s, 2);
      const reply = commentOf(REPLY, ADA, "Still true.");
      s.subscription(socket, threadSent(threadOf([theirs, reply]), 3));
      s.expect(data("comment", REPLY)).toHaveText(containing("Still true."));
      // The list was read before the reply: it does not take the reply away, and is asked for again.
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [threadOf([theirs])]),
      );
      s.expect(data("comment", REPLY)).toHaveText(containing("Still true."));
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [threadOf([theirs, reply])]),
      );
      s.expect(data("comment", REPLY)).toHaveText(containing("Still true."));
    }),
  ),
);

it.effect("a socket that opens again while the first threads load asks for them again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opening("comment");
      stateSent(s);
      s.subscription(
        socket,
        liveMessage(LiveMessage.ClosedSocket({ code: 1006, connection: 0, document: DOC.id })),
      );
      s.resolve(
        WaitToReconnect.make({ connection: 0, document: DOC.id, failures: 1 }),
        liveMessage(LiveMessage.ElapsedReconnect({ connection: 0, document: DOC.id })),
      );
      s.subscription(
        Subscription.keyOf("live", [DOC.id, 1]),
        liveMessage(LiveMessage.OpenedSocket({ connection: 1, document: DOC.id })),
      );
      s.resolve(
        LoadRoomState.make({ document: DOC.id }),
        liveMessage(
          LiveMessage.SettledLoadState({
            document: DOC.id,
            result: Result.succeed(Schema.decodeUnknownSync(RoomState)({ revisions: [], seq: 3 })),
          }),
        ),
      );
      // The list on its way was asked for before a thread the closed socket missed: a new one replaces it.
      expect(Array.filter(s.interrupted, ({ name }) => name === "LoadThreads")).toHaveLength(1);
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [threadOf([commentOf(ROOT, BO, "Sent while closed.")])]),
      );
      s.expect(mark).toHaveText(QUOTE);
    }),
  ),
);

it.effect("the address of a comment opens its thread when the thread comes over the room", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment", [], `${PATH}/note/${REPLY}`);
      stateSent(s);
      s.expect(data("comment", REPLY)).toBeAbsent();
      const theirs = commentOf(ROOT, BO, "Why this order?");
      const reply = commentOf(REPLY, ADA, "Because of the dates.");
      s.subscription(socket, threadSent(threadOf([theirs, reply]), 2));
      s.expect(data("comment", REPLY)).toHaveText(containing("Ada"));
    }),
  ),
);

it.effect("a refresh that fails keeps the threads, which the room still updates, and says so", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const first = commentOf(ROOT, BO, "Is this still true?");
      const s = yield* reading("comment", [threadOf([first])]);
      stateSent(s);
      s.click(thread(ROOT));
      newerSaved(s, 2);
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [], Result.fail("HTTP 500")),
      );
      s.expect(data("threads-refresh-failed")).toHaveText(containing("HTTP 500"));
      s.expect(data("threads-failed")).toBeAbsent();
      s.expect(data("comment", ROOT)).toHaveText(containing("Is this still true?"));
      // A reply the room sends after the failure still reaches the thread.
      const reply = commentOf(REPLY, ADA, "Still true.");
      s.subscription(socket, threadSent(threadOf([first, reply]), 3));
      s.expect(data("comment", REPLY)).toHaveText(containing("Still true."));
      s.click(byRole("button", { name: "Try again" }));
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [threadOf([first, reply])]),
      );
      s.expect(data("threads-refresh-failed")).toBeAbsent();
      s.expect(data("comment", REPLY)).toHaveText(containing("Still true."));
    }),
  ),
);

it.effect("a draft changed after a lost answer is sent with a new key", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment");
      threadSentByAda(s);
      s.resolve(
        postedThread(Option.none()),
        discussionMessage(
          DiscussionMessage.SettledStart({
            anchor: decodeAnchor(ANCHOR),
            clientId: "cl_first",
            result: Result.fail(LOST),
            submission: 1,
          }),
        ),
      );
      // The first text may have been written: changed text is a write of its own, not its retry.
      s.type(composerField, "Is this the right order at all?");
      s.click(byRole("button", { name: "Send" }));
      s.resolve(
        PostThread.make({
          anchor: decodeAnchor(ANCHOR),
          body: "Is this the right order at all?",
          document: DOC.id,
          maybeClientId: Option.none(),
          submission: 2,
        }),
        settledStart(commentOf(ROOT, ADA, "Is this the right order at all?"), 2),
      );
      s.expect(data("comment", ROOT)).toHaveText(containing("Is this the right order at all?"));
    }),
  ),
);

const OTHER = NoteId.make("n_cccccccc");

/** A second thread on the same passage, started by Bo. */
const otherThread = threadOf([commentOf(OTHER, BO, "And this one?", { thread: OTHER })], {
  root: OTHER,
});

it.effect("a refused resolve is told in its own thread, not in the one open when it answers", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment", [
        threadOf([commentOf(ROOT, BO, "Why this order?")]),
        otherThread,
      ]);
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Resolve" }));
      s.keepPending(PostResolved.make({ document: DOC.id, isResolved: true, thread: ROOT }));
      s.click(thread(OTHER));
      s.resolve(
        PostResolved.make({ document: DOC.id, isResolved: true, thread: ROOT }),
        discussionMessage(
          DiscussionMessage.SettledSetResolved({
            result: Result.fail(CommentFailure.Refused({ message: "You can only read this PRD." })),
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("comment", OTHER)).toHaveText(containing("And this one?"));
      s.expect(data("thread-refusal")).toBeAbsent();
      // Back in the thread it was for, the refusal says why the resolve did not happen.
      s.click(thread(ROOT));
      s.expect(data("thread-refusal")).toHaveText("You can only read this PRD.");
    }),
  ),
);

it.effect(
  "access that drops to read while a reply is being written keeps the reply to cancel",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading("comment", [threadOf([commentOf(ROOT, BO, "Why?")])]);
        stateSent(s);
        s.click(thread(ROOT));
        s.click(byRole("button", { name: "Reply" }));
        s.type(replyField, "Half written.");
        s.subscription(socket, roomSent({ access: "read", type: "access" }));
        s.expect(replyField).toHaveValue("Half written.");
        s.expect(byRole("button", { name: "Send" })).toBeDisabled();
        s.click(byRole("button", { name: "Cancel" }));
        s.expect(replyField).toBeAbsent();
      }),
    ),
);

it.effect("a marked passage takes focus, and Enter opens its thread", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment", [threadOf([commentOf(ROOT, BO, "Why this order?")])]);
      s.expect(mark).toHaveAttribute("tabindex", "0");
      s.expect(mark).toHaveAttribute("role", "button");
      s.keydown(mark, "Enter");
      s.expect(data("comment", ROOT)).toHaveText(containing("Why this order?"));
    }),
  ),
);

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

const EARLIER = "rev_aaaaaaaaaaaa";
const EARLIER_PATH = `/w/${PERSONAL.id}/d/${DOC.id}/history/${EARLIER}`;

/** The earlier revision as `GET .../revisions/:rev` sends it, with the PRD's text as it is now. */
const earlierBody = Schema.decodeUnknownSync(RevisionBody)({
  at: "2026-11-03T09:05:00.000Z",
  author: BO,
  bytes: 10,
  documentId: DOC.id,
  hash: String.repeat(64)("a"),
  id: EARLIER,
  kind: "prd",
  markdown: MARKDOWN,
  number: 1,
  parent: null,
  restoredFrom: null,
});

it.effect(
  "a thread open in the reader is not drawn over a revision, and a passage selected there is not commented on",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const threads = [threadOf([commentOf(ROOT, BO, "Why this order?")])];
        const s = yield* reading("comment", threads);
        s.click(thread(ROOT));
        s.expect(data("comment", ROOT)).toExist();
        s.pipe(followed(EARLIER_PATH));
        s.resolve(PushUrl.make({ path: EARLIER_PATH }), Message.CompletedNavigation());
        remembered(s);
        s.resolve(
          LoadHistory.make({ document: DOC.id, maybeRevision: Option.some(EARLIER) }),
          historyMessage(
            HistoryMessage.SettledLoad({
              document: DOC.id,
              maybeRevision: Option.some(EARLIER),
              result: Result.succeed({
                maybeBody: Option.some(earlierBody),
                revisions: [
                  Schema.decodeUnknownSync(Revision)(
                    Struct.omit(Schema.encodeSync(RevisionBody)(earlierBody), ["markdown"]),
                  ),
                ],
                view: viewOf(DOC, MARKDOWN, "comment"),
              }),
            }),
          ),
        );
        s.pipe(prdScrolledTo(FIRST_SECTION));
        s.expect(data("screen", "revision")).toExist();
        s.expect(data("detail")).toBeAbsent();
        // Text selected in the earlier revision is not a passage of the PRD to comment on.
        s.subscription("selection", Message.SelectedPassage({ quote: QUOTE, section: GOAL }));
        s.pipe(followed(PATH));
        s.resolve(PushUrl.make({ path: PATH }), Message.CompletedNavigation());
        remembered(s);
        s.resolve(
          LoadDocument.make({ document: DOC.id }),
          documentsMessage(
            DocumentsMessage.SettledLoadDocument({
              document: DOC.id,
              result: Result.succeed(viewOf(DOC, MARKDOWN, "comment")),
            }),
          ),
        );
        s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
        s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id, threads));
        s.pipe(prdScrolledTo(FIRST_SECTION));
        s.expect(data("screen", "reader")).toExist();
        s.expect(byRole("button", { name: "Comment" })).toExist();
        s.expect(byRole("button", { name: "Comment on selection" })).toBeAbsent();
      }),
    ),
);

it.effect("an answer to an earlier reply does not settle the reply sent after it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment", [threadOf([commentOf(ROOT, BO, "Why?")]), otherThread]);
      const posted = (body: string, submission: number) =>
        PostReply.make({
          body,
          document: DOC.id,
          maybeClientId: Option.none(),
          submission,
          thread: ROOT,
        });
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Reply" }));
      s.type(replyField, "First.");
      s.click(byRole("button", { name: "Send" }));
      s.keepPending(posted("First.", 1));
      // Ada turns to another thread while it is on its way, then writes a second reply here.
      s.click(thread(OTHER));
      s.click(byRole("button", { name: "Reply" }));
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Reply" }));
      s.type(replyField, "Second.");
      s.click(byRole("button", { name: "Send" }));
      s.keepPending(posted("Second.", 2));
      s.resolve(
        posted("First.", 1),
        discussionMessage(
          DiscussionMessage.SettledReply({
            clientId: "cl_first",
            result: Result.fail(LOST),
            submission: 1,
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("composer-error")).toBeAbsent();
      s.resolve(
        posted("Second.", 2),
        discussionMessage(
          DiscussionMessage.SettledReply({
            clientId: "cl_second",
            result: Result.succeed(decodeComment(commentOf(REPLY, ADA, "Second."))),
            submission: 2,
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("comment", REPLY)).toHaveText(containing("Second."));
      s.expect(replyField).toBeAbsent();
    }),
  ),
);

it.effect(
  "a marked passage inside a link stays the link's, and the heading's button opens its thread",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading(
          "comment",
          [threadOf([commentOf(ROOT, BO, "Which version?")])],
          PATH,
          "# Roadmap\n\n## Goal\n\nShip the [first version](https://example.com/v1), then the second.\n",
        );
        const linked = inside(byRole("link", { name: QUOTE }), data("thread", ROOT));
        s.expect(linked).toHaveText(QUOTE);
        // Not a control inside the link: no button named for the passage, nothing to tab to.
        s.expect(byRole("button", { name: QUOTE })).toBeAbsent();
        s.click(thread(ROOT));
        s.expect(data("comment", ROOT)).toHaveText(containing("Which version?"));
      }),
    ),
);

it.effect(
  "an earlier reply that was written joins its thread while a later one is on its way",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading("comment", [threadOf([commentOf(ROOT, BO, "Why?")]), otherThread]);
        const posted = (body: string, submission: number) =>
          PostReply.make({
            body,
            document: DOC.id,
            maybeClientId: Option.none(),
            submission,
            thread: ROOT,
          });
        s.click(thread(ROOT));
        s.click(byRole("button", { name: "Reply" }));
        s.type(replyField, "First.");
        s.click(byRole("button", { name: "Send" }));
        s.keepPending(posted("First.", 1));
        s.click(thread(OTHER));
        s.click(byRole("button", { name: "Reply" }));
        s.click(thread(ROOT));
        s.click(byRole("button", { name: "Reply" }));
        s.type(replyField, "Second.");
        s.click(byRole("button", { name: "Send" }));
        s.keepPending(posted("Second.", 2));
        s.resolve(
          posted("First.", 1),
          discussionMessage(
            DiscussionMessage.SettledReply({
              clientId: "cl_first",
              result: Result.succeed(decodeComment(commentOf(REPLY, ADA, "First."))),
              submission: 1,
              thread: ROOT,
            }),
          ),
        );
        // The first reply is in the thread, and the second is still on its way in the composer.
        s.expect(data("comment", REPLY)).toHaveText(containing("First."));
        s.expect(replyField).toHaveValue("Second.");
        const second = NoteId.make("n_dddddddd");
        s.resolve(
          posted("Second.", 2),
          discussionMessage(
            DiscussionMessage.SettledReply({
              clientId: "cl_second",
              result: Result.succeed(decodeComment(commentOf(second, ADA, "Second."))),
              submission: 2,
              thread: ROOT,
            }),
          ),
        );
        s.expect(data("comment", second)).toHaveText(containing("Second."));
        s.expect(replyField).toBeAbsent();
      }),
    ),
);

it.effect("a different draft that is refused keeps the key of the text sent first", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("comment");
      threadSentByAda(s);
      const failed = (clientId: string, submission: number) =>
        discussionMessage(
          DiscussionMessage.SettledStart({
            anchor: decodeAnchor(ANCHOR),
            clientId,
            result: Result.fail(LOST),
            submission,
          }),
        );
      s.resolve(postedThread(Option.none()), failed("cl_first", 1));
      s.type(composerField, "Too long.");
      s.click(byRole("button", { name: "Send" }));
      s.resolve(
        PostThread.make({
          anchor: decodeAnchor(ANCHOR),
          body: "Too long.",
          document: DOC.id,
          maybeClientId: Option.none(),
          submission: 2,
        }),
        failed("cl_long", 2),
      );
      // Back to the first text: it may have been written, so it goes with its own key.
      s.type(composerField, QUESTION);
      s.click(byRole("button", { name: "Send" }));
      s.resolve(
        postedThread(Option.some("cl_first"), 3),
        settledStart(commentOf(ROOT, ADA, QUESTION), 3),
      );
      s.expect(data("comment", ROOT)).toHaveText(containing(QUESTION));
    }),
  ),
);

it.effect("a refresh that fails hides the passages it could not check against the revision", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading("read", [threadOf([commentOf(ROOT, BO, "Is this still true?")])]);
      stateSent(s);
      s.click(thread(ROOT));
      s.expect(data("thread-quote")).toHaveText(QUOTE);
      // The newer revision no longer has the passage, and the threads that would say so do not load.
      newerSaved(s, 2);
      s.resolve(
        LoadThreads.make({ document: DOC.id }),
        threadsLoaded(DOC.id, [], Result.fail("HTTP 500")),
      );
      s.expect(data("thread-quote")).toBeAbsent();
      s.expect(data("comment", ROOT)).toHaveText(containing("Is this still true?"));
    }),
  ),
);

it.effect("a refused resolve that the room shows done after all is no longer told", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const theirs = commentOf(ROOT, BO, "Why this order?");
      const s = yield* reading("comment", [threadOf([theirs])]);
      stateSent(s);
      s.click(thread(ROOT));
      s.click(byRole("button", { name: "Resolve" }));
      // The resolve was saved, but its answer was lost on the way back.
      s.resolve(
        PostResolved.make({ document: DOC.id, isResolved: true, thread: ROOT }),
        discussionMessage(
          DiscussionMessage.SettledSetResolved({
            result: Result.fail(
              CommentFailure.Refused({ message: "The request did not get through." }),
            ),
            thread: ROOT,
          }),
        ),
      );
      s.expect(data("thread-refusal")).toHaveText("The request did not get through.");
      s.subscription(
        socket,
        threadSent(
          threadOf([theirs], {
            resolvedAt: "2026-11-05T11:00:00.000Z",
            resolvedBy: ADA,
            status: "resolved",
          }),
          2,
        ),
      );
      s.expect(data("thread-status", "resolved")).toHaveText(containing("Resolved by Ada"));
      s.expect(data("thread-refusal")).toBeAbsent();
    }),
  ),
);

it.effect("a marked passage in a link the reader cannot open still opens its thread", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const hidden = "doc:doc_dddddddddddd";
      const s = yield* reading(
        "comment",
        [threadOf([commentOf(ROOT, BO, "Which version?")])],
        PATH,
        `# Roadmap\n\n## Goal\n\nShip the [first version](${hidden}), then the second.\n`,
        { backlinks: [], links: [{ href: hidden, state: "unavailable" }] },
      );
      s.expect(inside(data("doc-link", "unavailable"), data("thread", ROOT))).toHaveText(QUOTE);
      s.expect(mark).toHaveAttribute("tabindex", "0");
      s.keydown(mark, "Enter");
      s.expect(data("comment", ROOT)).toHaveText(containing("Which version?"));
    }),
  ),
);
