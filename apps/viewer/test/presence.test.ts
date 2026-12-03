import { UiStruct } from "@effect/ui";
import { Presence, PresenceJson, PrdSectionId, ReadingJson } from "@prddd/contract";
import { assert, it } from "@effect/vitest";
import {
  Array,
  Context,
  Effect,
  Fiber,
  MutableRef,
  Number,
  Option,
  Ref,
  Schema,
  Stream,
  String,
} from "effect";
import { TestClock } from "effect/testing";
import { vi } from "vitest";

import { Message } from "../src/message.ts";
import { init } from "../src/init.ts";
import { PresenceConnection, Screen } from "../src/model.ts";
import { update } from "../src/update.ts";
import { InPage } from "../src/subscription/page.ts";
import {
  attachPresence,
  decodePresenceFrame,
  readingFrames,
  readingOf,
  type Reading,
} from "../src/subscription/presence.ts";
import { loaded } from "./fixtures.ts";

const encodePresence = Schema.encodeSync(PresenceJson);

it.prop(
  "a presence frame decodes to the presence it was encoded from",
  [Presence],
  ([presence]) => {
    assert.deepStrictEqual(
      Option.map(decodePresenceFrame(encodePresence(presence)), encodePresence),
      Option.some(encodePresence(presence)),
    );
  },
);

it.prop(
  "a frame cut short, or text that is not a presence, is dropped",
  [Presence, Schema.Int, Schema.String],
  ([presence, cut, text]) => {
    const frame = encodePresence(presence);
    assert.isTrue(
      Option.isNone(
        decodePresenceFrame(String.slice(0, Number.remainder(cut, frame.length))(frame)),
      ),
    );
    assert.isTrue(Option.isNone(decodePresenceFrame(`[${text}`)));
  },
);

it("a frame that is not text, such as a binary frame, is dropped", () => {
  assert.isTrue(Option.isNone(decodePresenceFrame(new ArrayBuffer(4))));
  assert.isTrue(Option.isNone(decodePresenceFrame(null)));
});

const encodeReading = Schema.encodeSync(ReadingJson);

const prd = (id: string) => PrdSectionId.make(id);

it("the window reads the section at the top, then the pinned one, and nothing before a trace is loaded", () => {
  assert.deepStrictEqual(readingOf(init().model), Option.none());
  const reader = UiStruct.evolve(loaded, { screen: () => Screen.Reader() });
  const { model: atTop } = update(reader, Message.ScrolledPrd({ id: prd("prd.goal") }));
  assert.deepStrictEqual(readingOf(atTop), Option.some(prd("prd.goal")));
  const { model: pinned } = update(atTop, Message.ClickedStatusLine({ id: prd("prd.viewer") }));
  assert.deepStrictEqual(readingOf(pinned), Option.some(prd("prd.viewer")));
  // Scrolling on does not move a pinned section.
  const { model: scrolled } = update(pinned, Message.ScrolledPrd({ id: prd("prd.later") }));
  assert.deepStrictEqual(readingOf(scrolled), Option.some(prd("prd.viewer")));
});

it.effect(
  "the current section is sent once the socket is open and each time it changes, and not when it stays",
  () =>
    Effect.gen(function* () {
      const isOpen = MutableRef.make(false);
      const section = MutableRef.make(Option.none<PrdSectionId>());
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      const fiber = yield* readingFrames(
        () => MutableRef.get(isOpen),
        () => MutableRef.get(section),
      ).pipe(
        Stream.runForEach((frame) => Ref.update(sent, Array.append(frame))),
        Effect.forkChild,
      );
      const tick = TestClock.adjust("100 millis");
      const framesAre = (wanted: ReadonlyArray<string>) =>
        Effect.map(Ref.get(sent), (frames) => assert.deepStrictEqual(frames, wanted));
      const goal = encodeReading({ reading: prd("prd.goal") });
      const viewer = encodeReading({ reading: prd("prd.viewer") });

      // Nothing to send while the socket is connecting, or while no section is known.
      yield* tick;
      MutableRef.set(section, Option.some(prd("prd.goal")));
      yield* tick;
      yield* framesAre([]);

      MutableRef.set(isOpen, true);
      yield* tick;
      yield* framesAre([goal]);

      yield* tick;
      yield* tick;
      yield* framesAre([goal]);

      MutableRef.set(section, Option.some(prd("prd.viewer")));
      yield* tick;
      yield* framesAre([goal, viewer]);
      yield* Fiber.interrupt(fiber);
    }),
);

/** The presence the viewer starts with when built for `kind`. */
const startingPresenceIn = (kind: "demo" | "hosted" | "local") => {
  vi.stubGlobal("__PRDDD_SOURCE__", kind);
  try {
    return init().model.presenceConnection;
  } finally {
    vi.unstubAllGlobals();
  }
};

it("only the prd serve build connects to presence: the demo and the hosted builds have no server for it", () => {
  assert.deepStrictEqual(startingPresenceIn("local"), PresenceConnection.Connecting());
  assert.deepStrictEqual(startingPresenceIn("demo"), PresenceConnection.Absent());
  assert.deepStrictEqual(startingPresenceIn("hosted"), PresenceConnection.Absent());
});

/** A socket that connects to nothing; `made` counts how many the page opened. */
const stubSockets = () => {
  const made = MutableRef.make(0);
  vi.stubGlobal("location", { host: "localhost", protocol: "http:", search: "" });
  vi.stubGlobal(
    "WebSocket",
    class extends EventTarget {
      static readonly OPEN = 1;
      readonly readyState = 0;
      constructor() {
        super();
        MutableRef.update(made, Number.increment);
      }
      close() {}
      send() {}
    },
  );
  return made;
};

/** The controls a direct subscription hands its attach callback, reading no section. */
const presenceControls = {
  emit: () => undefined,
  enter: (f: (latest: Reading) => void) => f({ maybeReading: Option.none() }),
  fail: () => undefined,
};

/** How many presence sockets a page of the `kind` build opens while the subscription runs. */
const socketsOpenedIn = (kind: "demo" | "hosted" | "local") =>
  Effect.gen(function* () {
    vi.stubGlobal("__PRDDD_SOURCE__", kind);
    const made = stubSockets();
    const detach = attachPresence(Context.make(InPage, true), presenceControls);
    yield* Effect.sleep("20 millis");
    detach();
    return MutableRef.get(made);
  }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals())));

it.live("only a page of the prd serve build opens the presence socket", () =>
  Effect.gen(function* () {
    const opened = yield* Effect.forEach(["local", "demo", "hosted"] as const, socketsOpenedIn);
    assert.deepStrictEqual(opened, [1, 0, 0]);
  }),
);
