import { NoteId, SectionId } from "@prddd/contract";
import { Anchor, Comment, DocumentView, RoomMessage, ThreadView } from "@prddd/contract/hosted";
import { Subscription } from "@effect/ui";
import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Effect, Option, Result, Schema, String, Struct } from "effect";
import { vi } from "vitest";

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
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadDocument, documentsMessage } from "../../src/hosted/documents.ts";
import { LoadRoomState, RefreshDocument, liveMessage } from "../../src/hosted/live.ts";
import { LiveMessage, RoomState } from "../../src/hosted/liveModel.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { urlFromString } from "../../src/url.ts";
import { byRole, containing, data, inside, prdScrolledTo, type ViewerSteps } from "../fixtures.ts";
import {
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

/** Ada opens the PRD with `access`, and the threads it holds are `threads`. */
const reading = (
  access: string,
  threads: ReadonlyArray<ReturnType<typeof threadOf>> = [],
  path = PATH,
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
          result: Result.succeed(viewOf(DOC, MARKDOWN, access)),
        }),
      ),
    );
    s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
    s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id, threads));
    s.pipe(prdScrolledTo(FIRST_SECTION));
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
const settledStart = (comment: ReturnType<typeof commentOf>) =>
  discussionMessage(
    DiscussionMessage.SettledStart({
      anchor: decodeAnchor(ANCHOR),
      result: Result.succeed(decodeComment(comment)),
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
        PostReply.make({ body: "Because of the dates.", document: DOC.id, thread: ROOT }),
        discussionMessage(
          DiscussionMessage.SettledReply({
            result: Result.succeed(decodeComment(reply)),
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
        PostReply.make({ body: "Because.", document: DOC.id, thread: ROOT }),
        discussionMessage(
          DiscussionMessage.SettledReply({
            result: Result.fail(CommentFailure.Refused({ message: "You can only read this PRD." })),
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
            seq: 2,
            type: "revision",
          }),
        );
        const newer = Schema.decodeUnknownSync(DocumentView)(
          Struct.assign(
            Schema.encodeSync(DocumentView)(
              viewOf(DOC, "# Roadmap\n\n## Goal\n\nShip it.\n", "comment"),
            ),
            {
              current: { prd: NEWER_REVISION, spec: null },
            },
          ),
        );
        s.resolve(
          RefreshDocument.make({ document: DOC.id }),
          liveMessage(
            LiveMessage.SettledRefresh({ document: DOC.id, result: Result.succeed(newer) }),
          ),
        );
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
          }),
          discussionMessage(
            DiscussionMessage.SettledStart({
              anchor: other,
              result: Result.succeed(decodeComment(commentOf(ROOT, ADA, "Elsewhere."))),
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
          }),
          discussionMessage(
            DiscussionMessage.SettledStart({
              anchor: decodeAnchor(Struct.assign(ANCHOR, { quote: null, section: null })),
              result: Result.succeed(decodeComment(commentOf(ROOT, ADA, "Where is the title?"))),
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
