import { it } from "@effect/vitest";
import { Array, Duration, Effect, Fiber, Option, Schema, Stream } from "effect";
import { expect, vi } from "vitest";

import {
  decodeRoomFrame,
  liveEntered,
  liveUpdated,
  liveSubscription,
  roomEvents,
} from "../../src/hosted/live.ts";
import { NO_BILLING } from "../../src/hosted/billing.ts";
import { NO_DISCUSSION } from "../../src/hosted/discussion.ts";
import { NO_DOC_LINKS } from "../../src/hosted/docLinks.ts";
import { NO_PLAN_SOURCE } from "../../src/hosted/plan.ts";
import { NO_SETTINGS } from "../../src/hosted/settings.ts";
import { NO_SHARING } from "../../src/hosted/sharing.ts";
import { Opened, NO_DOCUMENTS } from "../../src/hosted/directory.ts";
import { Editor } from "../../src/hosted/editorModel.ts";
import { History } from "../../src/hosted/historyModel.ts";
import { Live, LiveMessage, NO_LIVE, isFinalClose, waitAfter } from "../../src/hosted/liveModel.ts";
import { Account, type HostedModel } from "../../src/hosted/model.ts";
import { UiStruct } from "@effect/ui";
import { HostedRoute } from "../../src/hosted/route.ts";
import { init } from "../../src/init.ts";

// The room socket without a screen: how long it waits to come back, which frames it hears, and what
// one socket says as it opens, speaks and closes.

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const frame = (value: unknown) => decodeRoomFrame(encodeJson(value));

const closes = Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 1 }));

it.effect.prop("the wait doubles from 1 second and never passes 30", [closes], ([failures]) =>
  Effect.sync(() => {
    const wait = waitAfter(failures);
    expect(Duration.isLessThanOrEqualTo(wait, Duration.seconds(30))).toBe(true);
    expect(Duration.isGreaterThanOrEqualTo(wait, Duration.seconds(1))).toBe(true);
    // Never shorter than the one before it.
    expect(Duration.isGreaterThanOrEqualTo(wait, waitAfter(failures - 1))).toBe(true);
  }),
);

it.effect("the first close waits 1 second, the third 4, and from the sixth it is 30", () =>
  Effect.sync(() => {
    expect(Duration.toMillis(waitAfter(1))).toBe(1000);
    expect(Duration.toMillis(waitAfter(2))).toBe(2000);
    expect(Duration.toMillis(waitAfter(3))).toBe(4000);
    expect(Duration.toMillis(waitAfter(5))).toBe(16_000);
    expect(Duration.toMillis(waitAfter(6))).toBe(30_000);
    expect(Duration.toMillis(waitAfter(1000))).toBe(30_000);
  }),
);

it.effect("only the codes that say the room has no more for this person end the live updates", () =>
  Effect.sync(() => {
    expect(Array.map([4401, 4403, 4410], isFinalClose)).toEqual([true, true, true]);
    expect(Array.map([1000, 1001, 1006, 1011, 1012, 4400, 4402], isFinalClose)).toEqual(
      Array.replicate(false, 7),
    );
  }),
);

it.effect("a frame is a message the room sends, and nothing else is heard", () =>
  Effect.sync(() => {
    expect(Option.isSome(frame({ access: "none", type: "access" }))).toBe(true);
    expect(Option.isSome(frame({ participants: [], type: "reading" }))).toBe(true);
    expect(Option.isNone(frame({ type: "unknown" }))).toBe(true);
    expect(Option.isNone(frame({ access: "everything", type: "access" }))).toBe(true);
    // A revision without its record, and a frame that is not JSON.
    expect(Option.isNone(frame({ seq: 1, type: "revision" }))).toBe(true);
    expect(Option.isNone(decodeRoomFrame("{"))).toBe(true);
    expect(Option.isNone(decodeRoomFrame(new ArrayBuffer(4)))).toBe(true);
  }),
);

it.effect("the local and demo builds declare no room socket", () =>
  Effect.sync(() => {
    expect(liveSubscription(init().model).key).toBe("live-idle");
  }),
);

/** A socket a test drives: it records that the viewer closed it, and the test dispatches its events. */
class FakeSocket extends EventTarget {
  static readonly made: Array<FakeSocket> = [];
  isClosedByViewer = false;
  url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeSocket.made.push(this);
  }
  close() {
    this.isClosedByViewer = true;
  }
}

it.effect(
  "one socket says it opened, each message the room sends, and how it closed, then ends",
  () =>
    Effect.gen(function* () {
      vi.stubGlobal("WebSocket", FakeSocket);
      vi.stubGlobal("location", new URL("https://prddd.test/"));
      const fiber = yield* Effect.forkChild(Stream.runCollect(roomEvents("doc_cccccccccccc", 2)));
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      const [socket] = FakeSocket.made;
      expect(socket?.url).toBe("wss://prddd.test/api/documents/doc_cccccccccccc/live");
      const send = (data: unknown) => socket?.dispatchEvent(new MessageEvent("message", { data }));
      socket?.dispatchEvent(new Event("open"));
      send(encodeJson({ access: "read", type: "access" }));
      // Neither of these is a message the room sends.
      send("not json");
      send(encodeJson({ type: "unknown" }));
      socket?.dispatchEvent(new CloseEvent("close", { code: 4403 }));
      const events = yield* Fiber.join(fiber);
      expect(Array.map(events, ({ _tag }) => _tag)).toEqual([
        "OpenedSocket",
        "ReceivedRoomMessage",
        "ClosedSocket",
      ]);
      expect(events).toContainEqual(
        LiveMessage.ClosedSocket({ code: 4403, connection: 2, document: "doc_cccccccccccc" }),
      );
      expect(socket?.isClosedByViewer).toBe(true);
    }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals()))),
);

const DOCUMENT = "doc_cccccccccccc";

const stopped = Live.Watching({
  connection: 2,
  document: DOCUMENT,
  failures: 0,
  isOpen: false,
  isStopped: true,
  latest: [],
  maybeSeq: Option.none(),
});

it.effect(
  "a document the room shut out is forgotten once the route names another screen, and kept while it names this one",
  () =>
    Effect.sync(() => {
      const workspace = Option.some(
        HostedRoute.Workspace({ params: { workspace: "w_aaaaaaaaaaaa" } }),
      );
      const reader = Option.some(
        HostedRoute.Reader({
          params: { "*": "", document: `${DOCUMENT}-roadmap`, workspace: "w_aaaaaaaaaaaa" },
        }),
      );
      const revoked = Live.Revoked({ document: DOCUMENT });
      expect(liveEntered(stopped, workspace)).toEqual(NO_LIVE);
      expect(liveEntered(revoked, workspace)).toEqual(NO_LIVE);
      expect(liveEntered(stopped, reader)).toEqual(stopped);
      expect(liveEntered(revoked, reader)).toEqual(revoked);
      // A socket that is open or waiting is not forgotten: the document may come back.
      const waiting = Live.Watching({ ...stopped, isStopped: false });
      expect(liveEntered(waiting, workspace)).toEqual(waiting);
    }),
);

const OTHER = "doc_dddddddddddd";

/** The screens of the hosted build, each on its way to a document, with a socket open to it. */
const gettingDocuments = (document: string): HostedModel => ({
  account: Account.Checking(),
  billing: NO_BILLING,
  discussion: NO_DISCUSSION,
  docLinks: NO_DOC_LINKS,
  documents: UiStruct.evolve(NO_DOCUMENTS, { opened: () => Opened.Loading({ document }) }),
  editor: Editor.Loading({ document, kind: "prd" }),
  history: History.Loading({ document, maybeRevision: Option.none() }),
  live: Live.Watching({
    connection: 0,
    document: DOCUMENT,
    failures: 0,
    isOpen: true,
    isStopped: false,
    latest: [],
    maybeSeq: Option.none(),
  }),
  maybeCallbackError: Option.none(),
  maybeLast: Option.none(),
  maybeRoute: Option.none(),
  planSource: NO_PLAN_SOURCE,
  settings: NO_SETTINGS,
  sharing: NO_SHARING,
});

const accessNone = LiveMessage.ReceivedRoomMessage({
  connection: 0,
  document: DOCUMENT,
  message: { access: "none", type: "access" },
});

const hostedOf = (model: ReturnType<typeof init>["model"]) => Option.getOrThrow(model.maybeHosted);

it.effect("access none closes every screen that holds the document or is still getting it", () =>
  Effect.sync(() => {
    const model = UiStruct.evolve(init().model, {
      maybeHosted: () => Option.some(gettingDocuments(DOCUMENT)),
    });
    const closed = hostedOf(liveUpdated(model, gettingDocuments(DOCUMENT), accessNone).model);
    expect([
      Opened.guards.Closed(closed.documents.opened),
      Editor.guards.Closed(closed.editor),
      History.guards.Closed(closed.history),
    ]).toEqual([true, true, true]);
    expect(closed.live).toEqual(Live.Revoked({ document: DOCUMENT }));
    // Screens that are getting another document are left alone.
    const elsewhere = hostedOf(liveUpdated(model, gettingDocuments(OTHER), accessNone).model);
    expect([
      Opened.guards.Loading(elsewhere.documents.opened),
      Editor.guards.Loading(elsewhere.editor),
      History.guards.Loading(elsewhere.history),
    ]).toEqual([true, true, true]);
  }),
);
