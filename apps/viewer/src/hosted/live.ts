import {
  atLeast,
  type Access,
  type DocumentView,
  type Revision,
  RoomMessage,
} from "@prddd/contract/hosted";
import { Command, Subscription, UiStruct } from "@effect/ui";
import {
  Array,
  Effect,
  Filter,
  Match,
  Number,
  Option,
  Predicate,
  Result,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import { inPage } from "../subscription/page.ts";
import type { Return } from "../update.ts";
import { fetchDocument, fetchRoomState } from "./api.ts";
import { Opened } from "./directory.ts";
import { Threads, threadReceived } from "./discussion.ts";
import { threadsAsked } from "./discussionUpdate.ts";
import { documentIdOf } from "./documents.ts";
import { StoreDraft } from "./editor.ts";
import { Editor, draftKeptOf } from "./editorModel.ts";
import { ReloadRevisions, mergedRevisions } from "./history.ts";
import { History, revisionsOfKind } from "./historyModel.ts";
import {
  Live,
  LiveMessage,
  NO_LIVE,
  MADE_PRIVATE,
  isFinalClose,
  waitAfter,
  type RoomState,
} from "./liveModel.ts";
import { guard, isOpenAt, isReadable } from "./guard.ts";
import { HostedMessage } from "./message.ts";
import { Account, type HostedModel } from "./model.ts";
import { prdTraceOf } from "./prdTrace.ts";
import { HostedRoute } from "./route.ts";

// WHAT THE LIVE ROOM DOES. `update.ts` calls `liveEntered` when a route opens and `liveUpdated` for
// each `LiveMessage`, and `subscription/subscription.ts` lists `liveSubscription`; nothing else of
// it is shared. A screen that reads another kind of `RoomMessage` (a thread, the trace, an
// approval) adds one case to `applied` below and its own fields to the Model.

type Commands = NonNullable<Return["commands"]>;
type Watching = Extract<Live, { readonly _tag: "Watching" }>;

/** A fact of the live room, as the hosted Message that carries it. */
export const liveMessage = (message: LiveMessage) => hostedMessage(HostedMessage.Live({ message }));

// COMMANDS

/** Asks `GET /api/documents/:id/state` what the room holds, which a socket does each time it opens. */
export const LoadRoomState = Command.make(
  "LoadRoomState",
  { args: { document: Schema.String }, mode: "switch" },
  ({ document }) =>
    fetchRoomState(document).pipe(
      Effect.result,
      Effect.map((result) => liveMessage(LiveMessage.SettledLoadState({ document, result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks `GET /api/documents/:id` again, for the reader to show the revision someone saved. */
export const RefreshDocument = Command.make(
  "RefreshDocument",
  { args: { document: Schema.String }, mode: "switch" },
  ({ document }) =>
    fetchDocument(document).pipe(
      Effect.mapError((refused) => refused.message),
      Effect.result,
      Effect.map((result) => liveMessage(LiveMessage.SettledRefresh({ document, result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Waits as long as a socket that closed `failures` times should, then says it has. */
export const WaitToReconnect = Command.make(
  "WaitToReconnect",
  { args: { connection: Schema.Int, document: Schema.String, failures: Schema.Int } },
  ({ connection, document, failures }) =>
    Effect.sleep(waitAfter(failures)).pipe(
      Effect.as(liveMessage(LiveMessage.ElapsedReconnect({ connection, document }))),
    ),
);

// THE DOCUMENT THAT IS OPEN

/** The document a route names, whichever of its screens it is: its ID, without the reader's slug. */
export const documentOfRoute = (route: HostedRoute): Option.Option<string> =>
  HostedRoute.guards.Edit(route) ||
  HostedRoute.guards.History(route) ||
  HostedRoute.guards.Reader(route) ||
  HostedRoute.guards.Revision(route)
    ? documentIdOf(route.params.document)
    : Option.none();

/**
 * The document the screen holds and shows: the one its route names, once the reader, the editor or
 * the history has it. A document that did not load, or is not the person's, has no room to watch.
 */
export const openDocumentOf = (hosted: HostedModel): Option.Option<string> =>
  Option.filter(
    Option.flatMap(hosted.maybeRoute, documentOfRoute),
    (document) =>
      (Opened.guards.Shown(hosted.documents.opened) &&
        hosted.documents.opened.document === document) ||
      (Editor.guards.Open(hosted.editor) && hosted.editor.document === document) ||
      (History.guards.Open(hosted.history) && hosted.history.document === document),
  );

/**
 * What opening `maybeRoute` does to the live room. A document the person lost access to, or whose
 * socket the room closed for good, stays so while its screens are open; any other route forgets it,
 * so the document is asked for again the next time it opens.
 */
export const liveEntered = (live: Live, maybeRoute: Option.Option<HostedRoute>): Live =>
  (Live.guards.Revoked(live) || (Live.guards.Watching(live) && live.isStopped)) &&
  !Option.exists(
    Option.flatMap(maybeRoute, documentOfRoute),
    (document) => document === live.document,
  )
    ? NO_LIVE
    : live;

// THE SOCKET

const socketUrl = (document: string) =>
  `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/documents/${document}/live`;

const openSocket = (document: string) =>
  Effect.acquireRelease(
    Effect.sync(() => new WebSocket(socketUrl(document))),
    (socket) => Effect.sync(() => socket.close()),
  );

/** The room's message in a socket frame; none for a frame that is not text, not JSON or not a message the room sends. */
export const decodeRoomFrame = Schema.decodeUnknownOption(Schema.fromJsonString(RoomMessage));

/**
 * What one socket to a document's room says, as Messages: that it opened, each message the room
 * sends and, last, that it closed with a code. The stream ends there and its socket is closed; the
 * Model decides whether another one follows.
 */
export const roomEvents = (document: string, connection: number) =>
  Stream.unwrap(
    Effect.map(openSocket(document), (socket) =>
      Stream.merge(
        Stream.map(Stream.fromEventListener<Event>(socket, "open"), () =>
          LiveMessage.OpenedSocket({ connection, document }),
        ),
        Stream.merge(
          Stream.fromEventListener<MessageEvent>(socket, "message").pipe(
            Stream.filterMap(Filter.fromPredicateOption((event) => decodeRoomFrame(event.data))),
            Stream.map((message) =>
              LiveMessage.ReceivedRoomMessage({ connection, document, message }),
            ),
          ),
          Stream.map(Stream.fromEventListener<CloseEvent>(socket, "close"), ({ code }) =>
            LiveMessage.ClosedSocket({ code, connection, document }),
          ),
        ),
      ).pipe(Stream.takeUntil(LiveMessage.guards.ClosedSocket)),
    ),
  );

/** The socket the Model wants: the document that is open, and which socket of it, none when it wants none. */
export const socketWantedBy = (
  hosted: HostedModel,
): Option.Option<{ readonly connection: number; readonly document: string }> =>
  Option.flatMap(
    // The room opens for whoever the guard lets read the PRD, a signed-out visitor to a public one included.
    Option.filter(openDocumentOf(hosted), () =>
      Option.exists(hosted.maybeRoute, (route) => isReadable(guard(route, hosted.account))),
    ),
    (document) =>
      Live.match(hosted.live, {
        Idle: () => Option.some({ connection: 0, document }),
        Revoked: (revoked) =>
          revoked.document === document ? Option.none() : Option.some({ connection: 0, document }),
        Watching: (watching) =>
          watching.document !== document
            ? Option.some({ connection: 0, document })
            : watching.isStopped
              ? Option.none()
              : Option.some({ connection: watching.connection, document }),
      }),
  );

/**
 * The room's socket for as long as a document is open. A reconnect is a new `connection` in the
 * Model, which is a new key, so the old socket closes before the next opens.
 */
export const liveSubscription = (model: Model) =>
  Option.match(Option.flatMap(model.maybeHosted, socketWantedBy), {
    onNone: () => Subscription.make("live-idle", Stream.empty),
    onSome: ({ connection, document }) =>
      Subscription.make("live", [document, connection], ([room, socket]) =>
        inPage(roomEvents(room, socket).pipe(Stream.map(liveMessage))),
      ),
  });

// WHAT THE SCREENS TAKE FROM A MESSAGE

/** The code of a close that stands for a room whose state would not load: not one of the room's own. */
const STATE_NOT_LOADED = 1006;

/** A step of the update: the hosted Model it leaves and the Commands it asks for. */
interface Step {
  readonly commands: Commands;
  readonly hosted: HostedModel;
}

/** Whether a revision is by the person at the page, who needs no notice of what they saved. */
const isMine = (account: Account, revision: Revision): boolean =>
  Account.guards.SignedIn(account) &&
  revision.author.principal.kind === "user" &&
  revision.author.principal.userId === account.me.user.id;

/**
 * The revision someone else saved of the text the editor holds, that the draft is not based on:
 * none once the stale-save banner says it, and none for the person's own save.
 */
export const savedByOf = (hosted: HostedModel): Option.Option<Revision> =>
  Option.flatMap(Option.liftPredicate(hosted.editor, Editor.guards.Open), (editor) =>
    Option.flatMap(Option.liftPredicate(hosted.live, Live.guards.Watching), (live) =>
      Option.filter(
        Array.findFirst(live.latest, (revision) => revision.kind === editor.kind),
        (revision) =>
          live.document === editor.document &&
          Option.isNone(editor.maybeStale) &&
          revision.id !== editor.base &&
          !isMine(hosted.account, revision),
      ),
    ),
  );

/** The sentence under the editor's bar for a revision someone else saved. */
export const savedByText = (revision: Revision): string =>
  `Revision ${revision.number} was saved by ${revision.author.name}`;

const isEditing = (hosted: HostedModel, document: string): boolean =>
  Editor.guards.Open(hosted.editor) && hosted.editor.document === document;

const isBrowsing = (hosted: HostedModel, document: string): boolean =>
  History.guards.Open(hosted.history) && hosted.history.document === document;

/** The documents' views, changed by `change` wherever the screens hold the document. */
const viewChanged = (
  hosted: HostedModel,
  document: string,
  change: (view: DocumentView) => DocumentView,
): HostedModel =>
  UiStruct.evolve(hosted, {
    documents: (documents) => {
      const { opened } = documents;
      return Opened.guards.Shown(opened) && opened.document === document
        ? UiStruct.evolve(documents, { opened: () => UiStruct.evolve(opened, { view: change }) })
        : documents;
    },
    editor: (editor) =>
      Editor.guards.Open(editor) && isEditing(hosted, document)
        ? UiStruct.evolve(editor, { view: change })
        : editor,
    history: (history) =>
      History.guards.Open(history) && isBrowsing(hosted, document)
        ? UiStruct.evolve(history, { view: change })
        : history,
  });

/**
 * A revision the room announced, or the state it fetched, reaches the screens: the editor's notice
 * reads it from `latest`, the history lists it (and asks for the list again when it skips a
 * number), and a reader that shows an older PRD than the newest one known asks for the newest.
 */
const revisionApplied = (hosted: HostedModel, document: string, revision: Revision): Step => {
  const { live } = hosted;
  if (!Live.guards.Watching(live) || live.document !== document) {
    return { commands: [], hosted };
  }
  const isNewest = Option.match(
    Array.findFirst(live.latest, ({ kind }) => kind === revision.kind),
    { onNone: () => true, onSome: ({ number }) => revision.number > number },
  );
  const latest = isNewest
    ? Array.append(
        Array.filter(live.latest, ({ kind }) => kind !== revision.kind),
        revision,
      )
    : live.latest;
  // Whether the PRD shown is the newest one known, not whether this announcement is new: a refresh
  // that failed is asked for again when the state says the same revision after a reconnect.
  const { opened } = hosted.documents;
  const isReaderBehind =
    Opened.guards.Shown(opened) &&
    opened.document === document &&
    Option.exists(
      Array.findFirst(latest, ({ kind }) => kind === "prd"),
      ({ id }) => id !== opened.view.current.prd,
    );
  const { history } = hosted;
  // A kind with nothing listed yet has none before number 1.
  const isListBehind =
    History.guards.Open(history) &&
    history.document === document &&
    revision.number >
      Option.match(Array.head(revisionsOfKind(history.revisions, revision.kind)), {
        onNone: () => 0,
        onSome: ({ number }) => number,
      }) +
        1;
  // The first spec revision of a document that had none, and each newer one, is the spec the views point at.
  const withSpec =
    isNewest && revision.kind === "spec"
      ? viewChanged(hosted, document, (view) =>
          UiStruct.evolve(view, {
            current: (current) => UiStruct.evolve(current, { spec: () => revision.id }),
          }),
        )
      : hosted;
  return {
    commands: Array.appendAll(
      isReaderBehind ? [RefreshDocument.make({ document })] : [],
      History.guards.Open(history) && isListBehind
        ? [
            ReloadRevisions.make({
              document,
              isSpecListed:
                Predicate.isNotNull(history.view.current.spec) || revision.kind === "spec",
            }),
          ]
        : [],
    ),
    hosted: UiStruct.evolve(withSpec, {
      history: (open) =>
        History.guards.Open(open) && isBrowsing(hosted, document)
          ? UiStruct.evolve(open, {
              // A question about a restore is on the head the person saw: a newer revision drops it.
              maybeAsked: (asked) =>
                open.isRestoring || Array.some(open.revisions, ({ id }) => id === revision.id)
                  ? asked
                  : Option.none(),
              // A revision that skips a number is not listed until the missing ones are: the next
              // announcement, or reconnect, finds the gap still there and asks again.
              revisions: (revisions) =>
                isListBehind ? revisions : mergedRevisions(revisions, [revision]),
            })
          : open,
      live: () => UiStruct.evolve(live, { latest: () => latest }),
    }),
  };
};

const holdsOpened = (hosted: HostedModel, document: string): boolean =>
  !Opened.guards.Closed(hosted.documents.opened) && hosted.documents.opened.document === document;

const holdsEditor = (hosted: HostedModel, document: string): boolean =>
  !Editor.guards.Closed(hosted.editor) && hosted.editor.document === document;

const holdsHistory = (hosted: HostedModel, document: string): boolean =>
  !History.guards.Closed(hosted.history) && hosted.history.document === document;

/**
 * The person lost access to the document: every screen that holds it, or is still getting it, is
 * closed so that a late answer finds nothing to fill, the draft nobody saved is kept in the browser
 * first, and the shell says so where the document was.
 */
const accessLost = (hosted: HostedModel, document: string): Step => ({
  commands: Option.match(draftKeptOf(hosted.editor), {
    onNone: () => [],
    onSome: (kept) => (isEditing(hosted, document) ? [StoreDraft.make(kept)] : []),
  }),
  hosted: UiStruct.evolve(hosted, {
    // A visitor with no account is told the PRD is not available, where a person signed in is told they lost access.
    documents: (documents) =>
      holdsOpened(hosted, document)
        ? UiStruct.evolve(documents, {
            opened: () =>
              isOpenAt(hosted.maybeRoute, hosted.account)
                ? Opened.Unavailable({ document })
                : Opened.Closed(),
          })
        : documents,
    editor: (editor) => (holdsEditor(hosted, document) ? Editor.Closed() : editor),
    history: (history) => (holdsHistory(hosted, document) ? History.Closed() : history),
    live: () => Live.Revoked({ document }),
    // A guest's document is listed in "Shared with you" from what `/api/me` said.
    account: (account) =>
      Account.guards.SignedIn(account)
        ? UiStruct.evolve(account, {
            me: (me) =>
              UiStruct.evolve(me, { sharedWithMe: Array.filter(({ id }) => id !== document) }),
          })
        : account,
  }),
});

/**
 * The person's access to the document changed to `access`, which is not none: the views hold it,
 * and a screen with a write open does not offer the write on: the editor's Save and Save over it are
 * off by its view's access, and a question about a restore is dropped.
 */
const accessChanged = (hosted: HostedModel, document: string, access: Access): Step => {
  const isReadOnly = !atLeast(access, "edit");
  return {
    commands: [],
    hosted: UiStruct.evolve(
      viewChanged(hosted, document, (view) => UiStruct.evolve(view, { access: () => access })),
      {
        history: (history) =>
          isReadOnly && History.guards.Open(history) && isBrowsing(hosted, document)
            ? UiStruct.evolve(history, {
                maybeAsked: (asked) => (history.isRestoring ? asked : Option.none()),
              })
            : history,
      },
    ),
  };
};

/** What each message of the room does to the screens that hold the document; most do nothing yet. */
const applied = (hosted: HostedModel, document: string, message: RoomMessage): Step =>
  Match.value(message).pipe(
    Match.discriminators("type")({
      access: ({ access }) =>
        access === "none" ? accessLost(hosted, document) : accessChanged(hosted, document, access),
      revision: ({ revision }) => revisionApplied(hosted, document, revision),
      thread: ({ thread }) => ({
        commands: [],
        hosted: UiStruct.evolve(hosted, {
          discussion: (discussion) => threadReceived(discussion, document, thread),
        }),
      }),
      visibility: ({ visibility }) => ({
        commands: [],
        hosted: viewChanged(hosted, document, (view) =>
          UiStruct.evolve(view, { visibility: () => visibility }),
        ),
      }),
    }),
    // The trace, an event, an approval and who is reading are for the screens that show them.
    Match.orElse((): Step => ({ commands: [], hosted })),
  );

/** The `seq` a message carries; none for the two that are about this socket alone. */
const seqOf = (message: RoomMessage): Option.Option<number> =>
  Match.value(message).pipe(
    Match.discriminator("type")("access", "reading", () => Option.none<number>()),
    Match.orElse(({ seq }) => Option.some(seq)),
  );

/** Whether the viewer already has a message: its `seq` is at or below the newest it applied. */
const isHeld = (watching: Watching, message: RoomMessage): boolean =>
  Option.exists(
    Option.all({ held: watching.maybeSeq, seq: seqOf(message) }),
    ({ held, seq }) => seq <= held,
  );

/** The newest of the `seq` held, which may not be known yet, and one the room sent. */
const newestSeq = (held: Option.Option<number>, seq: number): Option.Option<number> =>
  Option.some(Option.match(held, { onNone: () => seq, onSome: (known) => Number.max(known, seq) }));

/** The room's state, fetched as the socket opened: its `seq` is the newest held, and each current revision is one announced. */
const stateTaken = (hosted: HostedModel, watching: Watching, state: RoomState): Step => {
  const taken = Array.reduce(
    state.revisions,
    {
      commands: [],
      hosted: UiStruct.evolve(hosted, {
        live: () =>
          UiStruct.evolve(watching, {
            failures: () => 0,
            maybeSeq: (held) => newestSeq(held, state.seq),
          }),
      }),
    },
    (step: Step, revision): Step => {
      const next = revisionApplied(step.hosted, watching.document, revision);
      return { commands: Array.appendAll(step.commands, next.commands), hosted: next.hosted };
    },
  );
  // A socket that opened again, after one that held state, catches up on the threads it missed:
  // the threads shown, and a first list on its way, which may have been read before them.
  const { threads } = taken.hosted.discussion;
  if (
    Option.isSome(watching.maybeSeq) &&
    (Threads.guards.Shown(threads) || Threads.guards.Loading(threads)) &&
    threads.document === watching.document
  ) {
    const asked = threadsAsked(taken.hosted, taken.hosted.discussion, watching.document);
    return {
      commands: Array.append(taken.commands, asked.command),
      hosted: UiStruct.evolve(taken.hosted, { discussion: () => asked.discussion }),
    };
  }
  return taken;
};

// THE MESSAGES

/**
 * What a Message of the live room does. One that no longer matches the socket the Model holds (a
 * late answer of an earlier socket, a close of a document that is no longer open) leaves the Model
 * as it is.
 */
export const liveUpdated = (model: Model, hosted: HostedModel, fact: LiveMessage): Return => {
  const ignored: Return = { model };
  const set = (next: HostedModel, commands: Commands = []): Return => ({
    commands,
    model: UiStruct.evolve(model, { maybeHosted: () => Option.some(next) }),
  });
  const setLive = (live: Live, commands: Commands = []): Return =>
    set(UiStruct.evolve(hosted, { live: () => live }), commands);
  /**
   * Runs `step` for the first socket of a document, which the Model held nothing of before: it is
   * made here, whether the socket opened or closed without ever opening.
   */
  const first = (
    document: string,
    connection: number,
    isOpen: boolean,
    step: (watching: Watching) => Return,
  ) =>
    connection === 0
      ? step(
          Live.Watching({
            connection,
            document,
            failures: 0,
            isOpen,
            isStopped: false,
            latest: [],
            maybeSeq: Option.none(),
          }),
        )
      : ignored;
  /** Runs `step` for the socket `connection` of `document`, if it is the one the Model holds. */
  const inSocket = (document: string, connection: number, step: (watching: Watching) => Return) =>
    Live.guards.Watching(hosted.live) &&
    hosted.live.document === document &&
    hosted.live.connection === connection
      ? step(hosted.live)
      : ignored;
  /**
   * Runs `step` for a socket of `document`: the one the Model holds, or else its first, when the
   * Model holds none of that document.
   */
  const inSocketOrFirst = (
    document: string,
    connection: number,
    isOpen: boolean,
    step: (watching: Watching) => Return,
  ) =>
    Live.match(hosted.live, {
      Idle: () => first(document, connection, isOpen, step),
      Revoked: (revoked) =>
        revoked.document === document ? ignored : first(document, connection, isOpen, step),
      Watching: (watching) =>
        watching.document === document
          ? inSocket(document, connection, step)
          : first(document, connection, isOpen, step),
    });
  const isAnonymous = isOpenAt(hosted.maybeRoute, hosted.account);
  /** The socket is open: the room's state is fetched, which is what a reconnect catches up with. */
  const openedAs = (watching: Watching): Return =>
    setLive(UiStruct.evolve(watching, { isOpen: () => true }), [
      LoadRoomState.make({ document: watching.document }),
    ]);
  /**
   * The socket closed, or never opened, or its state would not load, which is as good as a close: a
   * code that ends the live updates for good stops here, and any other waits to try the next socket.
   */
  const closedAs = (watching: Watching, code: number): Return =>
    watching.isStopped
      ? ignored
      : isFinalClose(code)
        ? set(
            UiStruct.evolve(hosted, {
              // A PRD made private under a visitor who has no account is cleared from the Model.
              documents: (documents) =>
                code === MADE_PRIVATE && isAnonymous && holdsOpened(hosted, watching.document)
                  ? UiStruct.evolve(documents, {
                      opened: () => Opened.Unavailable({ document: watching.document }),
                    })
                  : documents,
              live: () => UiStruct.evolve(watching, { isOpen: () => false, isStopped: () => true }),
            }),
          )
        : setLive(UiStruct.evolve(watching, { failures: Number.increment, isOpen: () => false }), [
            WaitToReconnect.make({
              connection: watching.connection,
              document: watching.document,
              failures: watching.failures + 1,
            }),
          ]);
  /** The room's state, or why it did not arrive, for the socket the Model holds. */
  const stateLoaded = (watching: Watching, result: Result.Result<RoomState, string>): Return =>
    Result.match(result, {
      onFailure: () => (watching.isOpen ? closedAs(watching, STATE_NOT_LOADED) : ignored),
      onSuccess: (state) => {
        const step = stateTaken(hosted, watching, state);
        return set(step.hosted, step.commands);
      },
    });
  return LiveMessage.match(fact, {
    ClosedSocket: ({ code, connection, document }) =>
      inSocketOrFirst(document, connection, false, (watching) => closedAs(watching, code)),
    ElapsedReconnect: ({ connection, document }) =>
      inSocket(document, connection, (watching) =>
        watching.isOpen || watching.isStopped
          ? ignored
          : setLive(UiStruct.evolve(watching, { connection: Number.increment })),
      ),
    OpenedSocket: ({ connection, document }) =>
      inSocketOrFirst(document, connection, true, openedAs),
    ReceivedRoomMessage: ({ connection, document, message }) =>
      inSocket(document, connection, (watching) => {
        if (isHeld(watching, message)) {
          return ignored;
        }
        const seen = UiStruct.evolve(watching, {
          maybeSeq: (held) =>
            Option.match(seqOf(message), {
              onNone: () => held,
              onSome: (seq) => newestSeq(held, seq),
            }),
        });
        const step = applied(UiStruct.evolve(hosted, { live: () => seen }), document, message);
        return set(step.hosted, step.commands);
      }),
    SettledLoadState: ({ document, result }) =>
      Live.guards.Watching(hosted.live) && hosted.live.document === document
        ? stateLoaded(hosted.live, result)
        : ignored,
    // The room's messages keep the access and the visibility current, so a read that was on its way
    // while one arrived does not put the older ones back.
    SettledRefresh: ({ document, result }) => {
      const { opened } = hosted.documents;
      return Result.isSuccess(result) && Opened.guards.Shown(opened) && opened.document === document
        ? set(
            UiStruct.evolve(hosted, {
              documents: (documents) =>
                UiStruct.evolve(documents, {
                  opened: () =>
                    Opened.Shown({
                      document,
                      trace: prdTraceOf(result.success.title, result.success.markdown),
                      view: UiStruct.evolve(result.success, {
                        access: () => opened.view.access,
                        visibility: () => opened.view.visibility,
                      }),
                    }),
                }),
            }),
          )
        : ignored;
    },
  });
};
