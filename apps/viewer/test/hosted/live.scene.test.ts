import { DocumentView, Revision, RevisionBody, RoomMessage } from "@prddd/contract/hosted";
import { it } from "@effect/vitest";
import { Subscription } from "@effect/ui";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Number, Option, Result, Schema, String, Struct, identity } from "effect";
import { expect } from "vitest";

import { Viewer } from "../../src/app.ts";
import { DocumentsMessage } from "../../src/hosted/directory.ts";
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadThreads } from "../../src/hosted/discussionUpdate.ts";
import { LoadDocument, documentsMessage } from "../../src/hosted/documents.ts";
import {
  LoadEditor,
  SaveRevision,
  StoreDraft,
  WaitToStoreDraft,
  editorMessage,
} from "../../src/hosted/editor.ts";
import { EditorMessage, SaveFailure, type Loaded } from "../../src/hosted/editorModel.ts";
import { LoadHistory, ReloadRevisions, historyMessage } from "../../src/hosted/history.ts";
import { HistoryMessage, type Loaded as HistoryLoaded } from "../../src/hosted/historyModel.ts";
import {
  LoadRoomState,
  RefreshDocument,
  WaitToReconnect,
  liveMessage,
} from "../../src/hosted/live.ts";
import { LiveMessage, RoomState } from "../../src/hosted/liveModel.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { prdTraceOf } from "../../src/hosted/prdTrace.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { PushUrl } from "../../src/route.ts";
import { RestoreRevision } from "../../src/hosted/history.ts";
import { UrlRequest } from "../../src/url.ts";
import { byRole, data, prdScrolledTo, sent, type ViewerSteps } from "../fixtures.ts";
import {
  PERSONAL,
  docLinksLoaded,
  threadsLoaded,
  documentOf,
  inHostedBuild,
  meOf,
  signedIn,
  viewOf,
} from "./support.ts";

// The room socket of an open PRD: what a message from it does to the reader, the editor and the
// history, which of its messages are heard, and how the socket comes back. The socket itself is a
// subscription the scene does not run: each message is delivered as that subscription would.

const DOC = documentOf("doc_cccccccccccc", "Roadmap");
const READER_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`;
const EDIT_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc/edit`;
const HISTORY_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc/history`;
const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version.\n";
const NEWER = "# Roadmap\n\n## Goal\n\nShip the second version.\n";
const BASE = "rev_aaaaaaaaaaaa";

const revisionId = (letter: string) => `rev_${String.repeat(12)(letter)}`;

const AUTHORS = {
  ada: { name: "Ada", principal: { kind: "user", userId: "u_ada" } },
  grace: { name: "Grace", principal: { kind: "user", userId: "u_grace" } },
};

/** A revision as the room sends it. */
const encodedRevision = (
  letter: string,
  number: number,
  author: keyof typeof AUTHORS = "grace",
  kind: "prd" | "spec" = "prd",
) => ({
  at: "2026-11-04T10:00:00.000Z",
  author: AUTHORS[author],
  bytes: 10,
  documentId: DOC.id,
  hash: String.repeat(64)("a"),
  id: revisionId(letter),
  kind,
  number,
  parent: null,
  restoredFrom: null,
});

const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);

/** The socket's key, which a Message is delivered under: the document and which socket of it. */
const socket = (connection: number) => Subscription.keyOf("live", [DOC.id, connection]);

/** A Message the room sent, as the subscription delivers it. */
const heard = (message: unknown, connection = 0) =>
  liveMessage(
    LiveMessage.ReceivedRoomMessage({
      connection,
      document: DOC.id,
      message: decodeRoomMessage(message),
    }),
  );

const revisionSent = (
  seq: number,
  letter: string,
  number: number,
  author: keyof typeof AUTHORS = "grace",
  kind: "prd" | "spec" = "prd",
) => heard({ revision: encodedRevision(letter, number, author, kind), seq, type: "revision" });

const accessSent = (access: string) => heard({ access, type: "access" });

const opened = (connection = 0) =>
  liveMessage(LiveMessage.OpenedSocket({ connection, document: DOC.id }));

const closed = (code: number, connection = 0) =>
  liveMessage(LiveMessage.ClosedSocket({ code, connection, document: DOC.id }));

/** What `GET /api/documents/:id/state` answers: the room's `seq` and the current revisions. */
const stateOf = (seq: number, revisions: ReadonlyArray<ReturnType<typeof encodedRevision>>) =>
  liveMessage(
    LiveMessage.SettledLoadState({
      document: DOC.id,
      result: Result.succeed(Schema.decodeUnknownSync(RoomState)({ revisions, seq })),
    }),
  );

/** The PRD as `GET /api/documents/:id` answers once revision b is current. */
const newerView = Schema.decodeUnknownSync(DocumentView)(
  Struct.assign(Schema.encodeSync(DocumentView)(viewOf(DOC, NEWER)), {
    current: { prd: revisionId("b"), spec: null },
  }),
);

/** Revision 7, whose save came first, as a refused save sends it. */
const theirs = Schema.decodeUnknownSync(RevisionBody)(
  Struct.assign(encodedRevision("b", 7), { markdown: "Their text.\n" }),
);

const LETTERS = Array.fromIterable("abcdefghijklmnop");
const letterOf = (number: number) => Option.getOrElse(Array.get(LETTERS, number - 1), () => "z");

const listed = (letter: string, number: number) =>
  Schema.decodeUnknownSync(Revision)(encodedRevision(letter, number));

const remembered = (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id: PERSONAL.id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** How many Commands named `name` wait for an answer. */
const waiting = (s: ViewerSteps, name: string) =>
  Array.length(Array.filter(s.pending, ({ command }) => command.name === name));

const at = (pathname: string) => Option.some({ hash: "", pathname, search: "" });

/**
 * Whether a socket is declared under `key`. The scene refuses a Message for a key nothing declares,
 * so this delivers an open to it and reports whether it was taken.
 */
const isListening = (s: ViewerSteps, key: string) =>
  Result.isSuccess(Result.try({ catch: identity, try: () => s.subscription(key, opened()) }));

const FIRST_SECTION = Option.getOrThrow(
  Array.head(prdTraceOf("Roadmap", MARKDOWN).prd.sections),
).id;

/** Ada opens the PRD at its address, and the reader shows `view`. */
const reading = (
  view: ReturnType<typeof viewOf> = viewOf(DOC, MARKDOWN),
  me: ReturnType<typeof meOf> = meOf([PERSONAL]),
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, { maybeUrl: at(READER_PATH) });
    s.resolve(LoadMe, signedIn(me));
    remembered(s);
    s.resolve(
      LoadDocument.make({ document: DOC.id }),
      documentsMessage(
        DocumentsMessage.SettledLoadDocument({ document: DOC.id, result: Result.succeed(view) }),
      ),
    );
    s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
    s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
    s.pipe(prdScrolledTo(FIRST_SECTION));
    return s;
  });

/** The reader's socket opened, and the room answered with its state. */
const connected = (
  s: ViewerSteps,
  seq: number,
  revisions: ReadonlyArray<ReturnType<typeof encodedRevision>> = [],
) => {
  s.subscription(socket(0), opened());
  s.resolve(LoadRoomState.make({ document: DOC.id }), stateOf(seq, revisions));
};

const loadedPrd = (maybeDraft: Option.Option<string> = Option.none()): Loaded => ({
  base: BASE,
  kind: "prd",
  markdown: MARKDOWN,
  maybeDraft,
  view: viewOf(DOC, MARKDOWN),
});

/** Ada opens the editor at its address, on the PRD's first revision. */
const editing = (loaded: Loaded = loadedPrd()) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, { maybeUrl: at(EDIT_PATH) });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
    remembered(s);
    s.resolve(
      LoadEditor.make({ document: DOC.id, kind: "prd" }),
      editorMessage(
        EditorMessage.SettledLoad({
          document: DOC.id,
          kind: "prd",
          result: Result.succeed(loaded),
        }),
      ),
    );
    return s;
  });

/** Ada opens the history at its address, with revisions 1 to 3. */
const browsing = (access = "edit") =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, { maybeUrl: at(HISTORY_PATH) });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
    remembered(s);
    const loaded: HistoryLoaded = {
      maybeBody: Option.none(),
      revisions: [listed("c", 3), listed("b", 2), listed("a", 1)],
      view: viewOf(DOC, MARKDOWN, access),
    };
    s.resolve(
      LoadHistory.make({ document: DOC.id, maybeRevision: Option.none() }),
      historyMessage(
        HistoryMessage.SettledLoad({
          document: DOC.id,
          maybeRevision: Option.none(),
          result: Result.succeed(loaded),
        }),
      ),
    );
    return s;
  });

const TEXT = byRole("textbox", { name: "PRD markdown" });
const NOTICE = data("saved-by");
const ROWS = data("revision");
const NO_ACCESS = data("screen", "no-access");

// OPENING AND RECONNECTING

it.effect(
  "the socket is declared once the PRD is shown, and its state is fetched when it opens",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, { maybeUrl: at(READER_PATH) });
        s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
        remembered(s);
        // The PRD is still on its way: there is nothing to watch.
        expect(isListening(s, socket(0))).toBe(false);
        s.resolve(
          LoadDocument.make({ document: DOC.id }),
          documentsMessage(
            DocumentsMessage.SettledLoadDocument({
              document: DOC.id,
              result: Result.succeed(viewOf(DOC, MARKDOWN)),
            }),
          ),
        );
        s.resolve(LoadDocLinks.make({ document: DOC.id }), docLinksLoaded(DOC.id));
        s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
        s.pipe(prdScrolledTo(FIRST_SECTION));
        expect(waiting(s, "LoadRoomState")).toBe(0);
        s.subscription(socket(0), opened());
        expect(waiting(s, "LoadRoomState")).toBe(1);
        s.resolve(LoadRoomState.make({ document: DOC.id }), stateOf(3, []));
      }),
    ),
);

it.effect(
  "a socket that closes is tried again after 1 second, then 2, and an open starts over",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading();
        connected(s, 3);
        s.subscription(socket(0), closed(1006));
        s.resolve(
          WaitToReconnect.make({ connection: 0, document: DOC.id, failures: 1 }),
          liveMessage(LiveMessage.ElapsedReconnect({ connection: 0, document: DOC.id })),
        );
        // The next socket has its own key, and the old one is gone.
        expect(isListening(s, socket(0))).toBe(false);
        s.subscription(socket(1), closed(1006, 1));
        s.resolve(
          WaitToReconnect.make({ connection: 1, document: DOC.id, failures: 2 }),
          liveMessage(LiveMessage.ElapsedReconnect({ connection: 1, document: DOC.id })),
        );
        // It opens: the room's state is fetched again, and the next close waits 1 second.
        s.subscription(socket(2), opened(2));
        s.resolve(LoadRoomState.make({ document: DOC.id }), stateOf(3, []));
        // The threads are fetched again too, as a comment sent while it was closed was missed.
        s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
        s.subscription(socket(2), closed(1006, 2));
        expect(Array.some(s.pending, ({ command }) => command.name === "WaitToReconnect")).toBe(
          true,
        );
        s.resolve(
          WaitToReconnect.make({ connection: 2, document: DOC.id, failures: 1 }),
          liveMessage(LiveMessage.ElapsedReconnect({ connection: 2, document: DOC.id })),
        );
      }),
    ),
);

it.effect.prop(
  "a socket the room closed for good is not tried again",
  [Schema.Literals([4401, 4403, 4410])],
  ([code]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading();
        connected(s, 3);
        s.subscription(socket(0), closed(code));
        expect(waiting(s, "WaitToReconnect")).toBe(0);
        // Nothing is listening for the document any more.
        expect(isListening(s, socket(0))).toBe(false);
        expect(isListening(s, socket(1))).toBe(false);
      }),
    ),
);

// THE READER

it.effect("a revision someone else saved is fetched and the reader shows its text", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading();
      connected(s, 3);
      s.subscription(socket(0), revisionSent(4, "b", 2));
      expect(waiting(s, "RefreshDocument")).toBe(1);
      s.expect(byRole("region", { name: "PRD" })).toHaveText(/first version/u);
      s.resolve(
        RefreshDocument.make({ document: DOC.id }),
        liveMessage(
          LiveMessage.SettledRefresh({
            document: DOC.id,
            result: Result.succeed(newerView),
          }),
        ),
      );
      // The PRD changed, so the threads are asked for again: a passage that changed says so.
      s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
      s.expect(byRole("region", { name: "PRD" })).toHaveText(/second version/u);
    }),
  ),
);

it.effect("a revision the reader already shows, and a spec revision, ask for nothing", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading();
      connected(s, 3, [encodedRevision("a", 1)]);
      s.subscription(socket(0), revisionSent(4, "a", 1));
      s.subscription(socket(0), revisionSent(5, "s", 1, "grace", "spec"));
      expect(waiting(s, "RefreshDocument")).toBe(0);
    }),
  ),
);

it.effect("access none removes the PRD, says so, and stops watching the room", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading();
      connected(s, 3);
      s.expect(byRole("region", { name: "PRD" })).toExist();
      s.subscription(socket(0), accessSent("none"));
      s.expect(byRole("region", { name: "PRD" })).toBeAbsent();
      s.expect(data("reader")).toBeAbsent();
      s.expect(NO_ACCESS).toExist();
      s.expect(byRole("alert")).toHaveText("You no longer have access to this PRD.");
      expect(isListening(s, socket(0))).toBe(false);
      // The room closes the socket after saying so: nothing to try again.
      expect(waiting(s, "WaitToReconnect")).toBe(0);
    }),
  ),
);

it.effect("a lower access is kept by the screens that hold the PRD", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      s.expect(byRole("button", { name: "Restore revision 3" })).toExist();
      s.subscription(socket(0), accessSent("comment"));
      s.expect(byRole("button", { name: "Restore revision 3" })).toBeAbsent();
      s.expect(ROWS).toExist();
    }),
  ),
);

// THE EDITOR

it.effect("a revision someone else saved shows a notice and leaves the draft alone", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing(loadedPrd(Option.some("# Roadmap\n\nMy half-written draft.\n")));
      connected(s, 3, [encodedRevision("a", 1)]);
      s.expect(NOTICE).toBeAbsent();
      s.subscription(socket(0), revisionSent(4, "b", 7, "grace"));
      s.expect(NOTICE).toHaveText("Revision 7 was saved by Grace");
      s.expect(TEXT).toHaveValue("# Roadmap\n\nMy half-written draft.\n");
      s.expect(data("stale")).toBeAbsent();
    }),
  ),
);

it.effect("the person's own save, and the revision their draft is based on, make no notice", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      connected(s, 3, [encodedRevision("a", 1)]);
      s.subscription(socket(0), revisionSent(4, "b", 2, "ada"));
      s.expect(NOTICE).toBeAbsent();
      s.subscription(socket(0), revisionSent(5, "a", 1, "grace"));
      s.expect(NOTICE).toBeAbsent();
    }),
  ),
);

it.effect("a spec revision is no notice for the PRD's editor", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      connected(s, 3, [encodedRevision("a", 1)]);
      s.subscription(socket(0), revisionSent(4, "s", 1, "grace", "spec"));
      s.expect(NOTICE).toBeAbsent();
    }),
  ),
);

it.effect("the notice gives way to the stale-save banner, which names the revision itself", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      connected(s, 3, [encodedRevision("a", 1)]);
      s.subscription(socket(0), revisionSent(4, "b", 7, "grace"));
      s.expect(NOTICE).toExist();
      const draft = "# Roadmap\n\nChanged.\n";
      s.type(TEXT, draft);
      s.resolve(WaitToStoreDraft, editorMessage(EditorMessage.ElapsedStoreDelay()));
      s.resolve(
        StoreDraft.make({ key: `${DOC.id}:prd:${BASE}`, text: draft }),
        editorMessage(EditorMessage.CompletedKeepDraft()),
      );
      s.click(byRole("button", { name: "Save" }));
      // Their save came first: the banner says so, and says it once.
      s.resolve(
        SaveRevision.make({ base: BASE, document: DOC.id, kind: "prd", markdown: draft }),
        editorMessage(
          EditorMessage.SettledSave({
            base: BASE,
            document: DOC.id,
            result: Result.fail(SaveFailure.Stale({ current: theirs })),
          }),
        ),
      );
      s.expect(data("stale-text")).toHaveText(
        "Someone saved revision 7 while you were editing. Your draft is still here.",
      );
      s.expect(NOTICE).toBeAbsent();
      s.expect(TEXT).toHaveValue(draft);
    }),
  ),
);

it.effect("access none closes the editor and keeps the draft in the browser", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const draft = "# Roadmap\n\nMy half-written draft.\n";
      const s = yield* editing(loadedPrd(Option.some(draft)));
      connected(s, 3);
      s.subscription(socket(0), accessSent("none"));
      s.expect(TEXT).toBeAbsent();
      s.expect(byRole("alert")).toHaveText("You no longer have access to this PRD.");
      s.resolve(
        StoreDraft.make({ key: `${DOC.id}:prd:${BASE}`, text: draft }),
        editorMessage(EditorMessage.CompletedKeepDraft()),
      );
    }),
  ),
);

// THE HISTORY AND THE ORDER OF MESSAGES

it.effect("a revision someone else saved is added to the list at the top, once", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      s.expect(data("revisions", "prd")).toHaveText(/^Revision 3 /u);
      s.subscription(socket(0), revisionSent(4, "d", 4));
      s.expect(byRole("link", { name: "Revision 4" })).toExist();
      s.expect(data("revisions", "prd")).toHaveText(/^Revision 4 /u);
      // Heard again, from the state a later socket fetches.
      s.subscription(socket(0), revisionSent(4, "d", 4));
      s.subscription(socket(0), stateOf(4, [encodedRevision("d", 4)]));
      s.expect(byRole("link", { name: "Revision 4" })).toExist();
    }),
  ),
);

it.effect.prop(
  "a message at or below the newest seq applied changes nothing, and one above it is applied",
  [
    Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
    Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 0 })),
  ],
  ([held, gap]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* browsing();
        connected(s, held);
        // At the seq held, or below it: heard before.
        s.subscription(socket(0), revisionSent(held, "d", 4));
        s.subscription(socket(0), revisionSent(Number.max(held - gap, 0), "e", 5));
        s.expect(byRole("link", { name: "Revision 4" })).toBeAbsent();
        s.expect(byRole("link", { name: "Revision 5" })).toBeAbsent();
        // Above it: new.
        s.subscription(socket(0), revisionSent(held + 1, "d", 4));
        s.expect(byRole("link", { name: "Revision 4" })).toExist();
        s.subscription(socket(0), revisionSent(held + 1, "e", 5));
        s.expect(byRole("link", { name: "Revision 5" })).toBeAbsent();
      }),
    ),
);

it.effect("a message of an earlier socket, and one the viewer does not use, change nothing", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      s.subscription(socket(0), closed(1006));
      s.resolve(
        WaitToReconnect.make({ connection: 0, document: DOC.id, failures: 1 }),
        liveMessage(LiveMessage.ElapsedReconnect({ connection: 0, document: DOC.id })),
      );
      // A late frame of socket 0, after socket 1 was asked for.
      s.subscription(socket(1), revisionSent(9, "d", 4));
      s.subscription(
        socket(1),
        heard({ participants: [{ name: "Grace", section: null }], type: "reading" }, 1),
      );
      expect(waiting(s, "WaitToReconnect")).toBe(0);
      s.expect(byRole("link", { name: "Revision 4" })).toBeAbsent();
    }),
  ),
);

// WHAT THE REVIEW FOUND

it.effect("a socket that closes before it ever opens is tried again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading();
      s.subscription(socket(0), closed(1006));
      s.resolve(
        WaitToReconnect.make({ connection: 0, document: DOC.id, failures: 1 }),
        liveMessage(LiveMessage.ElapsedReconnect({ connection: 0, document: DOC.id })),
      );
      s.subscription(socket(1), opened(1));
      s.resolve(LoadRoomState.make({ document: DOC.id }), stateOf(3, []));
    }),
  ),
);

it.effect(
  "a state that would not load is as good as a close: the next socket fetches it again",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading();
        s.subscription(socket(0), opened());
        s.resolve(
          LoadRoomState.make({ document: DOC.id }),
          liveMessage(
            LiveMessage.SettledLoadState({ document: DOC.id, result: Result.fail("HTTP 500") }),
          ),
        );
        s.resolve(
          WaitToReconnect.make({ connection: 0, document: DOC.id, failures: 1 }),
          liveMessage(LiveMessage.ElapsedReconnect({ connection: 0, document: DOC.id })),
        );
        s.subscription(socket(1), opened(1));
        s.resolve(LoadRoomState.make({ document: DOC.id }), stateOf(3, []));
      }),
    ),
);

it.effect("a refresh that failed is asked for again when the state still names that revision", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading();
      connected(s, 3);
      s.subscription(socket(0), revisionSent(4, "b", 2));
      s.resolve(
        RefreshDocument.make({ document: DOC.id }),
        liveMessage(
          LiveMessage.SettledRefresh({ document: DOC.id, result: Result.fail("HTTP 500") }),
        ),
      );
      s.expect(byRole("region", { name: "PRD" })).toHaveText(/first version/u);
      // The socket dropped and came back: its state says revision 2 is current.
      s.subscription(socket(0), closed(1006));
      s.resolve(
        WaitToReconnect.make({ connection: 0, document: DOC.id, failures: 1 }),
        liveMessage(LiveMessage.ElapsedReconnect({ connection: 0, document: DOC.id })),
      );
      s.subscription(socket(1), opened(1));
      s.resolve(LoadRoomState.make({ document: DOC.id }), stateOf(4, [encodedRevision("b", 2)]));
      s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
      expect(waiting(s, "RefreshDocument")).toBe(1);
      s.resolve(
        RefreshDocument.make({ document: DOC.id }),
        liveMessage(
          LiveMessage.SettledRefresh({ document: DOC.id, result: Result.succeed(newerView) }),
        ),
      );
      // The PRD changed, so the threads are asked for again: a passage that changed says so.
      s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
      s.expect(byRole("region", { name: "PRD" })).toHaveText(/second version/u);
    }),
  ),
);

it.effect(
  "a reader read that was on its way when access dropped does not bring the Edit link back",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading();
        connected(s, 3);
        s.expect(byRole("link", { name: "Edit" })).toExist();
        s.subscription(socket(0), revisionSent(4, "b", 2));
        s.subscription(socket(0), accessSent("comment"));
        s.expect(byRole("link", { name: "Edit" })).toBeAbsent();
        s.resolve(
          RefreshDocument.make({ document: DOC.id }),
          liveMessage(
            LiveMessage.SettledRefresh({ document: DOC.id, result: Result.succeed(newerView) }),
          ),
        );
        // The PRD changed, so the threads are asked for again: a passage that changed says so.
        s.resolve(LoadThreads.make({ document: DOC.id }), threadsLoaded(DOC.id));
        s.expect(byRole("region", { name: "PRD" })).toHaveText(/second version/u);
        s.expect(byRole("link", { name: "Edit" })).toBeAbsent();
      }),
    ),
);

it.effect("a revision that skips a number in the open history asks for the list again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      // Revisions 4 and 5 were saved while the socket was away: only 5 is current.
      s.subscription(socket(0), revisionSent(6, "e", 5));
      // It is not listed with the numbers before it missing: the list is asked for first.
      s.expect(byRole("link", { name: "Revision 5" })).toBeAbsent();
      s.resolve(
        ReloadRevisions.make({ document: DOC.id, isSpecListed: false }),
        historyMessage(
          HistoryMessage.SettledReload({
            document: DOC.id,
            result: Result.succeed(
              Array.map(Array.range(1, 5), (number) => listed(letterOf(number), number)),
            ),
          }),
        ),
      );
      s.expect(byRole("link", { name: "Revision 4" })).toExist();
      s.expect(data("revisions", "prd")).toHaveText(/^Revision 5 /u);
    }),
  ),
);

it.effect("a list that did not reload is asked for again by the next revision", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      s.subscription(socket(0), revisionSent(6, "e", 5));
      s.resolve(
        ReloadRevisions.make({ document: DOC.id, isSpecListed: false }),
        historyMessage(
          HistoryMessage.SettledReload({ document: DOC.id, result: Result.fail("503") }),
        ),
      );
      // The gap from revision 3 is still there, so a later revision asks again.
      s.subscription(socket(0), revisionSent(7, "f", 6));
      expect(waiting(s, "ReloadRevisions")).toBe(1);
      s.resolve(
        ReloadRevisions.make({ document: DOC.id, isSpecListed: false }),
        historyMessage(
          HistoryMessage.SettledReload({
            document: DOC.id,
            result: Result.succeed(
              Array.map(Array.range(1, 6), (number) => listed(letterOf(number), number)),
            ),
          }),
        ),
      );
      s.expect(byRole("link", { name: "Revision 4" })).toExist();
    }),
  ),
);

it.effect("a spec saved for the first time can be chosen in an editor that was already open", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* editing();
      connected(s, 3);
      s.expect(byRole("group", { name: "Text to edit" })).toBeAbsent();
      s.subscription(socket(0), revisionSent(4, "s", 1, "grace", "spec"));
      s.expect(byRole("group", { name: "Text to edit" })).toExist();
    }),
  ),
);

it.effect("the next revision in order asks for nothing more", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      s.subscription(socket(0), revisionSent(4, "d", 4));
      expect(waiting(s, "ReloadRevisions")).toBe(0);
    }),
  ),
);

it.effect(
  "a downgrade to read keeps the draft, says it cannot be saved, and drops a restore question",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const draft = "# Roadmap\n\nMy half-written draft.\n";
        const editor = yield* editing(loadedPrd(Option.some(draft)));
        connected(editor, 3);
        editor.subscription(socket(0), accessSent("read"));
        editor.expect(TEXT).toHaveValue(draft);
        editor
          .expect(byRole("alert"))
          .toHaveText("You can no longer edit this PRD. Your draft is still here.");
        // Typing keeps the warning, and neither Save nor a stale save's overwrite is offered.
        const typed = "# Roadmap\n\nMore of the draft.\n";
        editor.type(TEXT, typed);
        editor.resolve(WaitToStoreDraft, editorMessage(EditorMessage.ElapsedStoreDelay()));
        editor.resolve(
          StoreDraft.make({ key: `${DOC.id}:prd:${BASE}`, text: typed }),
          editorMessage(EditorMessage.CompletedKeepDraft()),
        );
        editor
          .expect(byRole("alert"))
          .toHaveText("You can no longer edit this PRD. Your draft is still here.");
        editor.expect(byRole("button", { name: "Save" })).toBeDisabled();
        editor.pipe(sent(editorMessage(EditorMessage.ClickedSave())));
        expect(waiting(editor, "SaveRevision")).toBe(0);

        const history = yield* browsing();
        connected(history, 3);
        history.click(byRole("button", { name: "Restore revision 2" }));
        history.expect(data("restore-question")).toExist();
        history.subscription(socket(0), accessSent("comment"));
        history.expect(data("restore-question")).toBeAbsent();
        history.expect(byRole("button", { name: "Restore revision 2" })).toBeAbsent();
      }),
    ),
);

it.effect(
  "access none while the editor is still loading leaves nothing for its answer to fill",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* reading();
        connected(s, 3);
        s.pipe(
          sent(
            Message.ClickedLink({
              request: UrlRequest.Internal({ url: { hash: "", pathname: EDIT_PATH, search: "" } }),
            }),
          ),
        );
        s.resolve(PushUrl.make({ path: EDIT_PATH }), Message.CompletedNavigation());
        remembered(s);
        s.subscription(socket(0), accessSent("none"));
        s.resolve(
          LoadEditor.make({ document: DOC.id, kind: "prd" }),
          editorMessage(
            EditorMessage.SettledLoad({
              document: DOC.id,
              kind: "prd",
              result: Result.succeed(loadedPrd()),
            }),
          ),
        );
        s.expect(TEXT).toBeAbsent();
        s.expect(byRole("alert")).toHaveText("You no longer have access to this PRD.");
      }),
    ),
);

// WHAT THE SECOND REVIEW FOUND

const restoredBody = Schema.decodeUnknownSync(RevisionBody)(
  Struct.assign(encodedRevision("d", 4, "ada"), { markdown: MARKDOWN }),
);

it.effect("a revision someone else saves while a restore is asked about drops the question", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      s.click(byRole("button", { name: "Restore revision 1" }));
      s.expect(data("restore-question")).toExist();
      s.subscription(socket(0), revisionSent(4, "d", 4, "grace"));
      // Confirming would have restored on top of what was current when it was asked.
      s.expect(data("restore-question")).toBeAbsent();
    }),
  ),
);

it.effect(
  "the person's own revision, announced before their restore answers, is still a restore",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* browsing();
        connected(s, 3);
        s.click(byRole("button", { name: "Restore revision 1" }));
        s.click(byRole("button", { name: "Restore" }));
        // The room announces the new revision before the restore's own answer comes back.
        s.keepPending(
          RestoreRevision.make({
            base: revisionId("c"),
            document: DOC.id,
            revision: revisionId("a"),
          }),
        );
        s.subscription(socket(0), revisionSent(4, "d", 4, "ada"));
        s.resolve(
          RestoreRevision.make({
            base: revisionId("c"),
            document: DOC.id,
            revision: revisionId("a"),
          }),
          historyMessage(
            HistoryMessage.SettledRestore({
              document: DOC.id,
              result: Result.succeed(restoredBody),
              revision: revisionId("a"),
            }),
          ),
        );
        s.expect(data("restored")).toHaveText("Restored as revision 4.");
        s.expect(data("unchanged")).toBeAbsent();
        s.expect(byRole("link", { name: "Revision 4" })).toExist();
      }),
    ),
);

it.effect("the person's own save of the other kind, announced during a restore, is listed", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* browsing();
      connected(s, 3);
      s.click(byRole("button", { name: "Restore revision 1" }));
      s.click(byRole("button", { name: "Restore" }));
      s.keepPending(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
      );
      s.subscription(socket(0), revisionSent(4, "s", 1, "ada", "spec"));
      s.expect(data("revisions", "spec")).toExist();
      s.resolve(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
        historyMessage(
          HistoryMessage.SettledRestore({
            document: DOC.id,
            result: Result.succeed(restoredBody),
            revision: revisionId("a"),
          }),
        ),
      );
    }),
  ),
);

it.effect("a document the person lost access to is no longer listed as shared with them", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const shared = [
        { access: "read", id: DOC.id, title: "Roadmap", workspaceName: "Acme" },
        { access: "read", id: "doc_dddddddddddd", title: "Plan", workspaceName: "Acme" },
      ];
      const s = yield* reading(viewOf(DOC, MARKDOWN), meOf([PERSONAL], shared));
      connected(s, 3);
      s.subscription(socket(0), accessSent("none"));
      s.pipe(
        sent(
          Message.ClickedLink({
            request: UrlRequest.Internal({ url: { hash: "", pathname: "/shared", search: "" } }),
          }),
        ),
      );
      s.resolve(PushUrl.make({ path: "/shared" }), Message.CompletedNavigation());
      s.expect(byRole("listitem")).toHaveText("Plan in Acme");
    }),
  ),
);

it.effect("a state that keeps failing is tried again after longer waits, not every second", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* reading();
      const failed = liveMessage(
        LiveMessage.SettledLoadState({ document: DOC.id, result: Result.fail("HTTP 500") }),
      );
      s.subscription(socket(0), opened());
      s.resolve(LoadRoomState.make({ document: DOC.id }), failed);
      s.resolve(
        WaitToReconnect.make({ connection: 0, document: DOC.id, failures: 1 }),
        liveMessage(LiveMessage.ElapsedReconnect({ connection: 0, document: DOC.id })),
      );
      s.subscription(socket(1), opened(1));
      s.resolve(LoadRoomState.make({ document: DOC.id }), failed);
      s.resolve(
        WaitToReconnect.make({ connection: 1, document: DOC.id, failures: 2 }),
        liveMessage(LiveMessage.ElapsedReconnect({ connection: 1, document: DOC.id })),
      );
    }),
  ),
);

it.effect(
  "a kind the history does not list yet is behind when its first revision is not number 1",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* browsing();
        connected(s, 3);
        // Spec revisions 1 and 2 were saved while the socket was away: only 2 is current.
        s.subscription(socket(0), revisionSent(5, "s", 2, "grace", "spec"));
        s.resolve(
          ReloadRevisions.make({ document: DOC.id, isSpecListed: true }),
          historyMessage(
            HistoryMessage.SettledReload({ document: DOC.id, result: Result.succeed([]) }),
          ),
        );
        // The first spec revision alone is not behind.
        s.subscription(socket(0), revisionSent(6, "t", 1, "grace", "spec"));
        expect(waiting(s, "ReloadRevisions")).toBe(0);
      }),
    ),
);
