import { Me, Way } from "@prddd/contract/hosted";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, Option, Predicate, Result, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { vi } from "vitest";

import {
  LAST_WORKSPACE_KEY,
  Refused,
  createWorkspace,
  fetchBacklinks,
  fetchDocLinks,
  fetchIdentity,
  rememberWorkspace,
  requestMagicLink,
  signInWithProvider,
} from "../../src/hosted/api.ts";
import { Identity, Provider } from "../../src/hosted/model.ts";
import { ACME, PERSONAL, decodeWorkspace, meOf } from "./support.ts";

// The hosted build's API client against a stub server that records what it was sent.

interface Sent {
  readonly body: string;
  readonly method: string;
  readonly url: string;
}

const textOf = (body: unknown): string =>
  Predicate.isUint8Array(body) ? new TextDecoder().decode(body) : String(body);

const asksForWays = (url: string) => new URL(url).pathname === "/api/sign-in-ways";

/** A server that answers each request with `reply` of its address, and the requests it got. */
const serving = (reply: (url: string) => Response) => {
  const sent: Array<Sent> = [];
  vi.stubGlobal("location", new URL("https://cairn.test/"));
  vi.stubGlobal("fetch", (url: URL | string, init: RequestInit = {}) => {
    sent.push({
      body: Predicate.isNullish(init.body) ? "" : textOf(init.body),
      method: Option.getOrElse(Option.fromNullishOr(init.method), () => "GET"),
      url: String(url),
    });
    return Promise.resolve(reply(String(url)));
  });
  return sent;
};

const json = (body: unknown, status = 200) =>
  new Response(encodeJson(body), { headers: { "content-type": "application/json" }, status });

const unstubbed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.ensuring(
    effect,
    Effect.sync(() => vi.unstubAllGlobals()),
  );

const running = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  Effect.provide(effect, FetchHttpClient.layer);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const encodeMe = Schema.encodeSync(Schema.fromJsonString(Me));

it.effect.prop(
  "a provider sign-in posts the provider and where to come back to, and gives the address Better Auth answers with",
  [Provider, Schema.String],
  ([provider, callbackURL]) =>
    unstubbed(
      Effect.gen(function* () {
        const sent = serving(() =>
          json({ redirect: false, url: "https://idp.test/authorize?s=1" }),
        );
        const url = yield* running(signInWithProvider(provider, callbackURL));
        assert(url).toBe("https://idp.test/authorize?s=1");
        assert(sent).toEqual([
          {
            body: encodeJson({
              callbackURL,
              disableRedirect: true,
              errorCallbackURL: callbackURL,
              provider,
            }),
            method: "POST",
            url: "https://cairn.test/api/auth/sign-in/social",
          },
        ]);
      }),
    ),
);

it.effect.prop(
  "an email link is requested with the address and where to come back to",
  [Schema.String, Schema.String],
  ([email, callbackURL]) =>
    unstubbed(
      Effect.gen(function* () {
        const sent = serving(() => json({ status: true }));
        yield* running(requestMagicLink(email, callbackURL));
        assert(sent).toEqual([
          {
            body: encodeJson({ callbackURL, email }),
            method: "POST",
            url: "https://cairn.test/api/auth/sign-in/magic-link",
          },
        ]);
      }),
    ),
);

const refusals = Schema.Literals([400, 401, 403, 404, 429, 500]);

it.effect.prop(
  "a refused sign-in carries the status and the reason Better Auth gave, or the status when it gave none",
  [refusals, Schema.String],
  ([status, message]) =>
    unstubbed(
      Effect.gen(function* () {
        serving(() => json({ code: "SOME_CODE", message }, status));
        const withReason = yield* Effect.flip(running(requestMagicLink("ada@example.com", "/")));
        assert(withReason).toEqual(new Refused({ message, status }));
        serving(() => new Response("Not Found", { status }));
        const without = yield* Effect.flip(running(signInWithProvider("github", "/")));
        assert(without).toEqual(new Refused({ message: `HTTP ${status}`, status }));
      }),
    ),
);

it.effect("a sign-in that gets no answer is refused with no status", () =>
  unstubbed(
    Effect.gen(function* () {
      vi.stubGlobal("location", new URL("https://cairn.test/"));
      vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
      const refused = yield* Effect.flip(running(requestMagicLink("ada@example.com", "/")));
      assert(refused.status).toBe(0);
    }),
  ),
);

it.effect("a workspace is created with its name, and the answer is decoded as the contract's", () =>
  unstubbed(
    Effect.gen(function* () {
      const sent = serving(() => json(ACME, 200));
      const made = yield* running(createWorkspace("Acme"));
      assert(made).toEqual(decodeWorkspace(ACME));
      assert(sent).toEqual([
        { body: '{"name":"Acme"}', method: "POST", url: "https://cairn.test/api/workspaces" },
      ]);
    }),
  ),
);

it.effect("a name the contract refuses is not sent, and a refusal gives its reason", () =>
  unstubbed(
    Effect.gen(function* () {
      const sent = serving(() => json({ code: "invalid-input", message: "Name taken." }, 400));
      const blank = yield* Effect.flip(running(createWorkspace("")));
      assert(Array.length(sent)).toBe(0);
      assert(blank).toMatch(/length/u);
      const refused = yield* Effect.flip(running(createWorkspace("Acme")));
      assert(refused).toBe("Name taken.");
    }),
  ),
);

it.effect("a signed-in person's Me is kept whole, with the workspace they last opened", () =>
  unstubbed(
    Effect.gen(function* () {
      const me = meOf(
        [PERSONAL, ACME],
        [{ access: "read", id: "doc_cccccccccccc", title: "Roadmap", workspaceName: "Acme" }],
      );
      serving(() => new Response(encodeMe(me), { status: 200 }));
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => (key === LAST_WORKSPACE_KEY ? ACME.id : null),
      });
      const identity = yield* running(fetchIdentity());
      assert(identity).toEqual(Identity.SignedIn({ maybeLast: Option.some(ACME.id), me }));
      vi.stubGlobal("localStorage", { getItem: () => null });
      const forgotten = yield* running(fetchIdentity());
      assert(forgotten).toEqual(Identity.SignedIn({ maybeLast: Option.none(), me }));
    }),
  ),
);

it.effect("a body that is no Me fails the load with its reason", () =>
  unstubbed(
    Effect.gen(function* () {
      const bodies = ["{}", "[]", "null", "<!doctype html>"];
      yield* Effect.forEach(bodies, (body) =>
        Effect.gen(function* () {
          serving(() => new Response(body, { status: 200 }));
          const error = yield* Effect.flip(running(fetchIdentity()));
          assert(error).toMatch(/^The workspace did not load: (?!The workspace did not load)/u);
        }),
      );
    }),
  ),
);

it.effect.prop(
  "a 401 loads GET /api/sign-in-ways, and gives the ways the screen offers in the order the server listed them",
  [Schema.Array(Way)],
  ([ways]) =>
    unstubbed(
      Effect.gen(function* () {
        const sent = serving((url) =>
          asksForWays(url)
            ? json({ ways })
            : json({ code: "unauthenticated", message: "Sign in first." }, 401),
        );
        const identity = yield* running(fetchIdentity());
        assert(identity).toEqual(Identity.SignedOut({ ways }));
        assert(Array.map(sent, ({ method, url }) => `${method} ${url}`)).toEqual([
          "GET https://cairn.test/api/me",
          "GET https://cairn.test/api/sign-in-ways",
        ]);
      }),
    ),
);

it.effect("a person who is signed in never asks which ways are on", () =>
  unstubbed(
    Effect.gen(function* () {
      const sent = serving(() => new Response(encodeMe(meOf([PERSONAL])), { status: 200 }));
      vi.stubGlobal("localStorage", { getItem: () => null });
      yield* running(fetchIdentity());
      assert(Array.map(sent, ({ url }) => url)).toEqual(["https://cairn.test/api/me"]);
    }),
  ),
);

it.effect("ways that cannot be loaded fail the load with the reason, and offer none", () =>
  unstubbed(
    Effect.gen(function* () {
      const unauthenticated = json({ code: "unauthenticated", message: "Sign in first." }, 401);
      const replies = [
        () => new Response("nope", { status: 503 }),
        () => json({ ways: ["github", "twitter"] }),
        () => json({}),
        () => Response.error(),
      ];
      yield* Effect.forEach(replies, (reply) =>
        Effect.gen(function* () {
          serving((url) => (asksForWays(url) ? reply() : unauthenticated.clone()));
          const error = yield* Effect.flip(running(fetchIdentity()));
          assert(error).toMatch(/^The workspace did not load: (?!The workspace did not load)/u);
        }),
      );
    }),
  ),
);

it.effect.prop(
  "a workspace the person opened is remembered under one key",
  [Schema.String],
  ([id]) =>
    unstubbed(
      Effect.gen(function* () {
        const kept: Array<readonly [string, string]> = [];
        vi.stubGlobal("localStorage", {
          setItem: (key: string, value: string) => kept.push([key, value]),
        });
        yield* rememberWorkspace(id);
        assert(kept).toEqual([[LAST_WORKSPACE_KEY, id]]);
        // A browser that will not keep it is left alone.
        vi.stubGlobal("localStorage", {
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
        });
        const refused = yield* Effect.result(rememberWorkspace(id));
        assert(refused).toEqual(Result.void);
      }),
    ),
);

// LINKS BETWEEN PRDS

const SOURCE = "doc_cccccccccccc";

it.effect("the links and backlinks of a PRD are read from their two routes", () =>
  unstubbed(
    Effect.gen(function* () {
      const links = [
        {
          excerpt: "Ship.",
          href: "doc:doc_dddddddddddd",
          sectionTitle: null,
          state: "readable",
          title: "Plan",
        },
        { href: "doc:doc_ffffffffffff", state: "unavailable" },
      ];
      const backlinks = [
        { id: "doc_gggggggggggg", section: null, sectionTitle: null, title: "Overview" },
      ];
      const sent = serving(() => json(Array.length(sent) === 1 ? links : backlinks));
      const read = yield* running(fetchDocLinks(SOURCE));
      assert(read).toEqual(links);
      const readBack = yield* running(fetchBacklinks(SOURCE));
      assert(readBack).toEqual(backlinks);
      assert(Array.map(sent, ({ method, url }) => [method, url])).toEqual([
        ["GET", `https://cairn.test/api/documents/${SOURCE}/links`],
        ["GET", `https://cairn.test/api/documents/${SOURCE}/backlinks`],
      ]);
    }),
  ),
);

it.effect("a link the server answers with a state the viewer does not know is refused", () =>
  unstubbed(
    Effect.gen(function* () {
      serving(() => json([{ href: "doc:doc_dddddddddddd", state: "hidden" }]));
      const result = yield* Effect.result(running(fetchDocLinks(SOURCE)));
      assert(Result.isFailure(result)).toBe(true);
    }),
  ),
);
