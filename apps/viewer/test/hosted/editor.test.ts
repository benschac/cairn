import { RevisionBody, RevisionId, StaleRevision } from "@prddd/contract/hosted";
import { expect as assert, it } from "@effect/vitest";
import { UiStruct } from "@effect/ui";
import {
  Array,
  Effect,
  Context,
  MutableHashMap,
  Option,
  Predicate,
  Result,
  Schema,
  MutableRef,
  String,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { vi } from "vitest";

import { fetchRevision, saveRevision } from "../../src/hosted/api.ts";
import { clearDrafts, readDraft, storeDraft } from "../../src/hosted/editor.ts";
import { Editor, SaveFailure, draftKeyOf, isUnsaved } from "../../src/hosted/editorModel.ts";
import {
  attachUnloadGuard,
  heldOf,
  onUnload,
  unsavedSubscription,
  type Held,
} from "../../src/hosted/unsaved.ts";
import { init } from "../../src/init.ts";
import { InPage } from "../../src/subscription/page.ts";
import { documentOf, inHostedBuild, viewOf } from "./support.ts";

// The editor's API calls against a stub server that records what it was sent, and the browser's copy
// of a draft against a stub of its storage.

interface Sent {
  readonly body: string;
  readonly method: string;
  readonly url: string;
}

const textOf = (body: unknown): string =>
  Predicate.isUint8Array(body)
    ? new TextDecoder().decode(body)
    : Predicate.isString(body)
      ? body
      : "";

/** A server that answers each request with `reply`, and the requests it got. */
const serving = (reply: () => Response) => {
  const requests: Array<Sent> = [];
  vi.stubGlobal("location", new URL("https://prddd.test/"));
  vi.stubGlobal("fetch", (url: URL | string, options: RequestInit = {}) => {
    requests.push({
      body: Predicate.isNullish(options.body) ? "" : textOf(options.body),
      method: Option.getOrElse(Option.fromNullishOr(options.method), () => "GET"),
      url: `${url}`,
    });
    return Promise.resolve(reply());
  });
  return requests;
};

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const json = (body: unknown, status = 200) =>
  new Response(encodeJson(body), { headers: { "content-type": "application/json" }, status });

const unstubbed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.ensuring(
    effect,
    Effect.sync(() => vi.unstubAllGlobals()),
  );

const running = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  Effect.provide(effect, FetchHttpClient.layer);

const DOCUMENT = "doc_cccccccccccc";

const revisionOf = (id: string, number: number, markdown: string) =>
  Schema.decodeUnknownSync(RevisionBody)({
    at: "2026-11-04T10:00:00.000Z",
    author: { name: "Grace", principal: { kind: "user", userId: "u_grace" } },
    bytes: markdown.length,
    documentId: DOCUMENT,
    hash: String.repeat(64)("a"),
    id,
    kind: "prd",
    markdown,
    number,
    parent: null,
    restoredFrom: null,
  });

const encodeRevision = Schema.encodeSync(RevisionBody);

const kind = Schema.Literals(["prd", "spec"]);

// SAVING

it.effect.prop(
  "a save posts the kind, the base and the draft with a client ID, and reads the revision it made",
  [kind, RevisionId, Schema.String],
  ([which, base, markdown]) =>
    unstubbed(
      Effect.gen(function* () {
        const made = revisionOf("rev_bbbbbbbbbbbb", 2, markdown);
        const requests = serving(() => json(encodeRevision(made), 201));
        const revision = yield* running(saveRevision(DOCUMENT, { base, kind: which, markdown }));
        assert(revision).toEqual(made);
        assert(Array.length(requests)).toBe(1);
        const request = Option.getOrThrow(Array.head(requests));
        assert(request.method).toBe("POST");
        assert(request.url).toBe(`https://prddd.test/api/documents/${DOCUMENT}/revisions`);
        const body = Schema.decodeUnknownSync(
          Schema.Struct({
            base: Schema.String,
            clientId: Schema.NonEmptyString,
            kind: Schema.String,
            markdown: Schema.String,
          }),
        )(decodeJson(request.body));
        assert(body.base).toBe(base);
        assert(body.kind).toBe(which);
        assert(body.markdown).toBe(markdown);
      }),
    ),
);

it.effect(
  "each save has a client ID of its own, so a save is not mistaken for the one before it",
  () =>
    unstubbed(
      Effect.gen(function* () {
        const requests = serving(() =>
          json(encodeRevision(revisionOf("rev_bbbbbbbbbbbb", 2, "x")), 201),
        );
        const save = saveRevision(DOCUMENT, {
          base: "rev_aaaaaaaaaaaa",
          kind: "prd",
          markdown: "x",
        });
        yield* running(save);
        yield* running(save);
        const ids = Array.map(
          requests,
          (request) =>
            Schema.decodeUnknownSync(Schema.Struct({ clientId: Schema.String }))(
              decodeJson(request.body),
            ).clientId,
        );
        assert(Array.length(ids)).toBe(2);
        assert(Array.dedupe(ids)).toHaveLength(2);
      }),
    ),
);

it.effect.prop(
  "a save answered 409 with stale-revision fails with the current revision, whatever its number",
  [Schema.Int.check(Schema.isBetween({ maximum: 99_999, minimum: 2 })), Schema.String],
  ([number, markdown]) =>
    unstubbed(
      Effect.gen(function* () {
        const current = revisionOf("rev_bbbbbbbbbbbb", number, markdown);
        serving(() =>
          json(
            {
              code: "stale-revision",
              current: encodeRevision(current),
              message: "Someone saved first.",
            },
            409,
          ),
        );
        const result = yield* running(
          saveRevision(DOCUMENT, { base: "rev_aaaaaaaaaaaa", kind: "prd", markdown: "mine" }),
        ).pipe(Effect.result);
        assert(result).toEqual(Result.fail(SaveFailure.Stale({ current })));
      }),
    ),
);

it.effect(
  "a save that is refused for any other reason fails with the reason the server gave, or its status",
  () =>
    unstubbed(
      Effect.gen(function* () {
        const attempt = running(
          saveRevision(DOCUMENT, { base: "rev_aaaaaaaaaaaa", kind: "prd", markdown: "mine" }),
        ).pipe(Effect.result);

        serving(() => json({ code: "forbidden", message: "You cannot edit this PRD." }, 403));
        const answer1 = yield* attempt;
        assert(answer1).toEqual(
          Result.fail(SaveFailure.Refused({ message: "You cannot edit this PRD." })),
        );

        // A conflict that is not a stale revision is not shown as one.
        serving(() => json({ code: "conflict", message: "Try again." }, 409));
        const answer2 = yield* attempt;
        assert(answer2).toEqual(Result.fail(SaveFailure.Refused({ message: "Try again." })));

        serving(() => new Response("<html>", { status: 502 }));
        const answer3 = yield* attempt;
        assert(answer3).toEqual(Result.fail(SaveFailure.Refused({ message: "HTTP 502" })));

        vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
        const offline = yield* attempt;
        assert(Result.isFailure(offline) && SaveFailure.guards.Refused(offline.failure)).toBe(true);
      }),
    ),
);

it.effect("a stale-revision answer with a malformed revision is a refusal, not a stale save", () =>
  unstubbed(
    Effect.gen(function* () {
      serving(() =>
        json(
          { code: "stale-revision", current: { number: "seven" }, message: "Someone saved first." },
          409,
        ),
      );
      const result = yield* running(
        saveRevision(DOCUMENT, { base: "rev_aaaaaaaaaaaa", kind: "prd", markdown: "mine" }),
      ).pipe(Effect.result);
      assert(result).toEqual(Result.fail(SaveFailure.Refused({ message: "Someone saved first." })));
    }),
  ),
);

it.effect("a base that is not a revision ID is not sent", () =>
  unstubbed(
    Effect.gen(function* () {
      const requests = serving(() => json({}, 201));
      const result = yield* running(
        saveRevision(DOCUMENT, { base: "7", kind: "prd", markdown: "mine" }),
      ).pipe(Effect.result);
      assert(Result.isFailure(result) && SaveFailure.guards.Refused(result.failure)).toBe(true);
      assert(Array.length(requests)).toBe(0);
    }),
  ),
);

it.effect("a revision is read from its own address", () =>
  unstubbed(
    Effect.gen(function* () {
      const made = revisionOf("rev_ssssssssssss", 3, "# Spec\n");
      const requests = serving(() => json(encodeRevision(made)));
      const revision = yield* running(fetchRevision(DOCUMENT, "rev_ssssssssssss"));
      assert(revision).toEqual(made);
      assert(requests).toEqual([
        {
          body: "",
          method: "GET",
          url: `https://prddd.test/api/documents/${DOCUMENT}/revisions/rev_ssssssssssss`,
        },
      ]);
    }),
  ),
);

it.effect("the contract's own StaleRevision is what the viewer reads", () =>
  Effect.sync(() => {
    const current = revisionOf("rev_bbbbbbbbbbbb", 7, "Theirs.\n");
    const stale = Schema.decodeUnknownSync(StaleRevision)({
      code: "stale-revision",
      current: encodeRevision(current),
      message: "Someone saved first.",
    });
    assert(stale.current).toEqual(current);
  }),
);

// THE BROWSER'S COPY OF A DRAFT

/** A storage that keeps what it is given, and the keys it holds. */
const stubStorage = () => {
  const held = MutableHashMap.empty<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => Option.getOrNull(MutableHashMap.get(held, key)),
    removeItem: (key: string) => MutableHashMap.remove(held, key),
    setItem: (key: string, value: string) => MutableHashMap.set(held, key, value),
  });
  return held;
};

it.effect.prop(
  "a draft is kept under its document, kind and base, read back, and dropped",
  [kind, RevisionId, Schema.String],
  ([which, base, text]) =>
    unstubbed(
      Effect.gen(function* () {
        const held = stubStorage();
        const key = draftKeyOf(DOCUMENT, which, base);
        assert(key).toBe(`${DOCUMENT}:${which}:${base}`);
        const answer4 = yield* readDraft(key);
        assert(answer4).toEqual(Option.none());
        yield* storeDraft(key, text);
        const answer5 = yield* readDraft(key);
        assert(answer5).toEqual(Option.some(text));
        assert(Array.fromIterable(MutableHashMap.keys(held))).toEqual([key]);
        yield* clearDrafts([key, "another"]);
        const answer6 = yield* readDraft(key);
        assert(answer6).toEqual(Option.none());
        assert(MutableHashMap.size(held)).toBe(0);
      }),
    ),
);

it.effect("a browser that will not keep a draft is left alone", () =>
  unstubbed(
    Effect.gen(function* () {
      // A storage with no methods: every call on it fails.
      vi.stubGlobal("localStorage", {});
      yield* storeDraft("key", "text");
      yield* clearDrafts(["key"]);
      const answer7 = yield* readDraft("key");
      assert(answer7).toEqual(Option.none());
    }),
  ),
);

// THE PAGE GOING

const BASE_ID = "rev_aaaaaaaaaaaa";

/** The viewer's Model with an editor open on a draft and the text last saved. */
const withDraft = (draft: string, saved: string) =>
  UiStruct.evolve(init().model, {
    maybeHosted: (maybeHosted) =>
      Option.map(maybeHosted, (hosted) =>
        UiStruct.evolve(hosted, {
          editor: () =>
            Editor.Open({
              base: BASE_ID,
              document: DOCUMENT,
              draft,
              isDraftCopied: false,
              isPreview: false,
              isSaving: false,
              isStoreScheduled: false,
              kind: "prd",
              loadedBase: BASE_ID,
              maybeError: Option.none(),
              maybeLeaving: Option.none(),
              maybeSaved: Option.none(),
              maybeStale: Option.none(),
              saved,
              view: viewOf(documentOf(DOCUMENT, "Roadmap"), saved),
            }),
        }),
      ),
  });

it.effect.prop(
  "the page keeps exactly the draft that differs from the text last saved, under its key",
  [Schema.String, Schema.String],
  ([draft, saved]) =>
    inHostedBuild(
      Effect.sync(() => {
        const held = heldOf(withDraft(draft, saved));
        assert(held.maybeKept).toEqual(
          draft === saved
            ? Option.none()
            : Option.some({ key: `${DOCUMENT}:prd:${BASE_ID}`, text: draft }),
        );
        assert(
          Option.exists(withDraft(draft, saved).maybeHosted, ({ editor }) => isUnsaved(editor)),
        ).toBe(draft !== saved);
      }),
    ),
);

it.effect("only the editor holds a listener for the page going", () =>
  inHostedBuild(
    Effect.sync(() => {
      assert(unsavedSubscription(init().model).key).toBe("unsaved-idle");
      assert(unsavedSubscription(withDraft("a", "a")).key).toBe("unsaved");
    }),
  ),
);

/** An event that records whether it was cancelled. */
const cancelling = () => {
  const cancelled = MutableRef.make(0);
  return {
    cancelled,
    event: { preventDefault: () => MutableRef.update(cancelled, (count) => count + 1) },
  };
};

it.effect.prop(
  "asked to go with an unsaved draft the page asks first and writes the draft to the browser; with none it does nothing",
  [Schema.String, Schema.String],
  ([key, text]) =>
    unstubbed(
      Effect.gen(function* () {
        const held = stubStorage();
        const quiet = cancelling();
        onUnload({ maybeKept: Option.none() }, quiet.event);
        assert(MutableRef.get(quiet.cancelled)).toBe(0);
        assert(MutableHashMap.size(held)).toBe(0);

        const asking = cancelling();
        onUnload({ maybeKept: Option.some({ key, text }) }, asking.event);
        assert(MutableRef.get(asking.cancelled)).toBe(1);
        const kept = yield* readDraft(key);
        assert(kept).toEqual(Option.some(text));
      }),
    ),
);

/** The controls a direct subscription hands its attach callback, answering `enter` with `latest`. */
const controls = (latest: Held) => ({
  emit: () => undefined,
  enter: (f: (latest: Held) => void) => f(latest),
  fail: () => undefined,
});

it.effect(
  "the page listens to beforeunload while the subscription runs, and to nothing outside a page",
  () =>
    unstubbed(
      Effect.sync(() => {
        const page = new EventTarget();
        vi.stubGlobal("window", page);
        const held = stubStorage();
        const goes = () => {
          const event = new Event("beforeunload", { cancelable: true });
          page.dispatchEvent(event);
          return event.defaultPrevented;
        };

        const kept = { maybeKept: Option.some({ key: "k", text: "typed" }) };
        const detach = attachUnloadGuard(Context.make(InPage, true), controls(kept));
        assert(goes()).toBe(true);
        assert(MutableHashMap.get(held, "k")).toEqual(Option.some("typed"));
        detach();
        assert(goes()).toBe(false);

        // Nothing unsaved: the listener is there and lets the page go.
        const idle = attachUnloadGuard(
          Context.make(InPage, true),
          controls({ maybeKept: Option.none() }),
        );
        assert(goes()).toBe(false);
        idle();

        // A host with no page adds none.
        const away = attachUnloadGuard(Context.make(InPage, false), controls(kept));
        assert(goes()).toBe(false);
        away();
      }),
    ),
);
