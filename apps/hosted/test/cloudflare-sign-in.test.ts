import { Me, randomId } from "@prddd/contract/hosted";
import { expect, layer } from "@effect/vitest";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  Array,
  Effect,
  HashSet,
  Layer,
  Option,
  Predicate,
  Record,
  Redacted,
  Ref,
  Schema,
  String,
  Struct,
} from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { vi } from "vitest";

import { AccountSettings, type AccountSettingsShape } from "../src/auth.ts";
import { HostedEnv } from "../src/env.ts";
import { ReportedFailures } from "../src/http/reported-failures.ts";
import { Routes } from "../src/http/routes.ts";
import { Mailer, type Mail } from "../src/mailer.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      readonly MIGRATIONS: D1Migration[];
    }
  }
}

const origin = "https://hosted.test";

const settings: AccountSettingsShape = {
  billing: "managed",
  origin,
  secret: Redacted.make("a-test-secret-that-signs-no-real-session"),
  socialProviders: {
    github: { clientId: "stub-github", clientSecret: "stub-github-secret", enabled: true },
    cloudflare: { clientId: "stub-cloudflare", enabled: true },
  },
  ways: HashSet.fromIterable(["github", "cloudflare", "email"] as const),
};

// The routes as the Worker serves them, with a `Mailer` that keeps what it is asked to send.
const outbox = Ref.makeUnsafe<ReadonlyArray<Mail>>([]);
const services = Layer.mergeAll(
  HostedEnv.layer(env),
  Layer.succeed(AccountSettings, AccountSettings.of(settings)),
  Mailer.test(outbox),
);
const web = HttpRouter.toWebHandler(
  Routes.pipe(Layer.provide(services), Layer.provide(ReportedFailures)),
);

/** The Worker's routes for a deployment whose `PRDDD_AUTH` is `auth`, its settings decoded from its bindings. */
const deployedWith = (auth: string) => {
  const bindings = HostedEnv.layer(
    Struct.assign(env, { PRDDD_AUTH: auth, PRDDD_CLOUDFLARE_CLIENT_ID: "stub-cloudflare" }),
  );
  return HttpRouter.toWebHandler(
    Routes.pipe(
      Layer.provide(
        Layer.mergeAll(
          bindings,
          AccountSettings.layer.pipe(Layer.provide(bindings)),
          Mailer.test(outbox),
        ),
      ),
      Layer.provide(ReportedFailures),
    ),
  );
};
const cloudflareOnly = deployedWith("cloudflare");

const migrate = Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));

/** A fresh address for each person, so tests that share the database never share one. */
const address = (name: string) => `${name}-${randomId("t")}@example.test`;

// CLOUDFLARE AND GITHUB, STUBBED

/** What Cloudflare's token endpoint was sent: the form and the `Authorization` header, if any. */
interface TokenRequest {
  readonly form: FormData;
  readonly authorization: Option.Option<string>;
}

const tokenRequests = Ref.makeUnsafe<ReadonlyArray<TokenRequest>>([]);

/** A Cloudflare account's code: the token it is exchanged for names its id and email. */
const cloudflareCode = (id: string, email: string) => `${id} ${email}`;

/** Cloudflare's `/user` for a token made by `cloudflareCode`, which leaves the email unconfirmed. */
const cloudflareUser = (authorization: string) => {
  const [id, email] = String.split(String.replace("Bearer ", "")(authorization), " ");
  return Response.json({
    success: true,
    errors: [],
    result: { id, email, first_name: "From", last_name: "Cloudflare" },
  });
};

/** GitHub's `/user` and `/user/emails` for a token that is the person's email, which GitHub confirmed. */
const githubUser = (authorization: string, pathname: string) => {
  const email = String.replace("Bearer ", "")(authorization);
  return pathname === "/user"
    ? Response.json({
        id: `github-${email}`,
        login: email,
        name: "From GitHub",
        email,
        avatar_url: "",
      })
    : Response.json([{ email, primary: true, verified: true }]);
};

/** Answers the token and profile requests a sign-in makes, as Cloudflare and GitHub would. */
const providers = (input: RequestInfo | URL, init?: RequestInit) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const request = new Request(input, init);
      const { host, pathname } = new URL(request.url);
      const authorization = Option.fromNullOr(request.headers.get("authorization"));
      const exchanged = Effect.gen(function* () {
        const form = yield* Effect.promise(() => request.formData());
        const code = form.get("code");
        return {
          form,
          response: Response.json({
            access_token: Predicate.isString(code) ? code : "",
            token_type: "bearer",
            expires_in: 3600,
          }),
        };
      });
      if (host === "dash.cloudflare.com" && pathname === "/oauth2/token") {
        const { form, response } = yield* exchanged;
        yield* Ref.update(tokenRequests, Array.append({ form, authorization }));
        return response;
      }
      if (host === "github.com" && pathname === "/login/oauth/access_token")
        return (yield* exchanged).response;
      if (host === "api.github.com")
        return githubUser(
          Option.getOrElse(authorization, () => ""),
          pathname,
        );
      if (host === "api.cloudflare.com" && pathname === "/client/v4/user")
        return cloudflareUser(Option.getOrElse(authorization, () => ""));
      return new Response("Not stubbed.", { status: 599 });
    }),
  );

const stubProviders = Effect.sync(() => vi.stubGlobal("fetch", providers));

// A BROWSER

/**
 * A browser at one deployment: its cookies, sent with each request it makes and set by each response
 * it gets.
 */
const browser = (
  deployment: { readonly handler: (request: Request) => Promise<Response> } = web,
) => ({
  cookies: Ref.makeUnsafe<Record<string, string>>({}),
  deployment,
});
type Browser = ReturnType<typeof browser>;

/** The cookies a response sets: `name=value` pairs, an expired one as an empty value. */
const setCookies = (response: Response) =>
  Array.map(response.headers.getSetCookie(), (cookie) => {
    const [pair] = String.split(cookie, ";");
    const [name, ...value] = String.split(pair, "=");
    const expired = String.includes("Max-Age=0")(cookie);
    return [name, expired ? "" : Array.join(value, "=")] as const;
  });

const visit = Effect.fn("visit")(function* (jar: Browser, url: string, init: RequestInit = {}) {
  const cookies = yield* Ref.get(jar.cookies);
  const cookie = Array.join(
    Array.map(
      Record.toEntries(Record.filter(cookies, String.isNonEmpty)),
      ([name, value]) => `${name}=${value}`,
    ),
    "; ",
  );
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  const response = yield* Effect.promise(() =>
    jar.deployment.handler(new Request(new URL(url, origin), Struct.assign(init, { headers }))),
  );
  yield* Ref.update(jar.cookies, (held) =>
    Array.reduce(setCookies(response), held, (next, [name, value]) =>
      Record.set(next, name, value),
    ),
  );
  return response;
});

const startsSession = (response: Response) =>
  Array.some(response.headers.getSetCookie(), String.includes("session_token="));

const SignInReply = Schema.Struct({ url: Schema.String });

/** Posts `payload` as JSON to `path` from `jar`, as the viewer does. */
const postJson = Effect.fn("postJson")(function* (jar: Browser, path: string, payload: unknown) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(payload);
  return yield* visit(jar, path, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body,
  });
});

/** Asks to sign in with `provider`, as the sign-in screen does, and returns the provider's address. */
const startSignIn = (jar: Browser, provider: string, extra: Record<string, unknown> = {}) =>
  postJson(
    jar,
    "/api/auth/sign-in/social",
    Struct.assign(
      { provider, callbackURL: "/", errorCallbackURL: "/", disableRedirect: true },
      extra,
    ),
  );

/**
 * Starts a sign-in with `provider` in `jar` and comes back to its callback with the sign-in's state and
 * `params` alone, and returns the callback's answer.
 */
const callbackWith = Effect.fn("callbackWith")(function* (
  jar: Browser,
  provider: string,
  params: Record<string, string>,
) {
  const started = yield* startSignIn(jar, provider);
  expect(started.status).toBe(200);
  const { url } = yield* Effect.flatMap(
    Effect.promise(() => started.json()),
    Schema.decodeUnknownEffect(SignInReply),
  );
  const state = Option.getOrElse(
    Option.fromNullOr(new URL(url).searchParams.get("state")),
    () => "",
  );
  const callback = new URL(`/api/auth/callback/${provider}`, origin);
  callback.searchParams.set("state", state);
  Array.forEach(Record.toEntries(params), ([name, value]) =>
    callback.searchParams.set(name, value),
  );
  return yield* visit(jar, callback.toString());
});

/** Signs in with `provider` in `jar`, the provider answering with `code`, and returns the callback's answer. */
const signInWith = (
  jar: Browser,
  provider: string,
  code: string,
  params: Record<string, string> = {},
) => callbackWith(jar, provider, Struct.assign({ code }, params));

/** The confirmation link in the last mail the test `Mailer` kept, which went to `email`. */
const lastLink = Effect.fn("lastLink")(function* (email: string) {
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  expect(mail.to).toBe(email);
  return yield* Effect.fromOption(
    Array.findFirst(
      String.split(mail.text, "\n"),
      String.startsWith(`${origin}/api/cloudflare-sign-in/confirm?token=`),
    ),
  );
});

const me = Effect.fn("me")(function* (jar: Browser) {
  const response = yield* visit(jar, "/api/me");
  expect(response.status).toBe(200);
  return yield* Effect.flatMap(
    Effect.promise(() => response.json()),
    Schema.decodeUnknownEffect(Me),
  );
});

const mailCount = Effect.map(Ref.get(outbox), Array.length);

const accountsOf = (email: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{ readonly providerId: string }>`
        select a.providerId from account a join user u on u.id = a.userId
        where u.email = ${email} order by a.providerId`,
  ).pipe(Effect.map(Array.map(({ providerId }) => providerId)));

const usersWith = (email: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly id: string }>`select id from user where email = ${email}`,
  );

/** Runs `effect` with Better Auth's clock moved `ms` ahead, and puts the clock back after. */
const later = <A, E, R>(ms: number, effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(vi.getRealSystemTime() + ms);
    }),
    () => effect,
    () => Effect.sync(() => vi.useRealTimers()),
  );

/** Where a response sends the browser, and the `error` it names there. */
const errorOf = (response: Response) =>
  Option.flatMap(Option.fromNullOr(response.headers.get("location")), (location) =>
    Option.fromNullOr(new URL(location, origin).searchParams.get("error")),
  );

layer(services)("signing in with Cloudflare", (it) => {
  it.effect(
    "a first Cloudflare sign-in with a GitHub user's email signs no one in and mails a link that links the account",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        yield* stubProviders;
        const ada = address("ada");
        const github = browser();
        const signedUp = yield* signInWith(github, "github", ada);
        expect(startsSession(signedUp)).toBe(true);
        const adaMe = yield* me(github);

        const laptop = browser();
        const before = yield* mailCount;
        const first = yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-ada", ada));
        expect([first.status, startsSession(first)]).toEqual([302, false]);
        expect(errorOf(first)).toEqual(Option.some("cloudflare_link_sent"));
        const mailed = yield* mailCount;
        expect(mailed).toBe(before + 1);
        const unlinked = yield* accountsOf(ada);
        expect(unlinked).toEqual(["github"]);

        const link = yield* lastLink(ada);
        const opened = yield* visit(laptop, link);
        expect([opened.status, startsSession(opened)]).toEqual([302, true]);
        expect(opened.headers.get("location")).toBe("/");
        const laptopMe = yield* me(laptop);
        expect(laptopMe.user.id).toBe(adaMe.user.id);
        const linked = yield* accountsOf(ada);
        expect(linked).toEqual(["cloudflare", "github"]);

        // The next Cloudflare sign-in goes straight in, with no mail.
        const phone = browser();
        const sent = yield* mailCount;
        const again = yield* signInWith(phone, "cloudflare", cloudflareCode("cf-ada", ada));
        expect([again.status, startsSession(again)]).toEqual([302, true]);
        const phoneMe = yield* me(phone);
        expect(phoneMe.user.id).toBe(adaMe.user.id);
        const mailedAfter = yield* mailCount;
        expect(mailedAfter).toBe(sent);

        // The link works once.
        const reused = yield* visit(laptop, link);
        expect(startsSession(reused)).toBe(false);
        expect(errorOf(reused)).toEqual(Option.some("INVALID_TOKEN"));

        // And not after five minutes.
        const bea = address("bea");
        const tablet = browser();
        yield* signInWith(tablet, "cloudflare", cloudflareCode("cf-bea", bea));
        const stale = yield* lastLink(bea);
        const expired = yield* later(5 * 60_000 + 1_000, visit(tablet, stale));
        expect(startsSession(expired)).toBe(false);
        expect(errorOf(expired)).toEqual(Option.some("INVALID_TOKEN"));
        const beas = yield* usersWith(bea);
        expect(beas).toEqual([]);
      }),
  );

  it.effect(
    "the link opened without the browser's cookie signs no one in and links nothing; the next sign-in mails again",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        yield* stubProviders;
        const cy = address("cy");
        const github = browser();
        yield* signInWith(github, "github", cy);
        const laptop = browser();
        yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-cy", cy));
        const link = yield* lastLink(cy);

        const elsewhere = browser();
        const opened = yield* visit(elsewhere, link);
        expect(startsSession(opened)).toBe(false);
        expect(errorOf(opened)).toEqual(Option.some("cloudflare_other_browser"));
        const cyAccounts = yield* accountsOf(cy);
        expect(cyAccounts).toEqual(["github"]);
        const signedOut = yield* visit(elsewhere, "/api/me");
        expect(signedOut.status).toBe(401);

        const before = yield* mailCount;
        const again = yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-cy", cy));
        expect(startsSession(again)).toBe(false);
        const mailed = yield* mailCount;
        expect(mailed).toBe(before + 1);
      }),
  );

  it.effect(
    "a first Cloudflare sign-in to an address with no user creates none until its link is followed",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        yield* stubProviders;
        const dee = address("dee");
        const laptop = browser();
        const first = yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-dee", dee));
        expect(startsSession(first)).toBe(false);
        const dees = yield* usersWith(dee);
        expect(dees).toEqual([]);
        const link = yield* lastLink(dee);
        const opened = yield* visit(laptop, link);
        expect(startsSession(opened)).toBe(true);
        const { user, workspaces } = yield* me(laptop);
        expect(user.email).toBe(dee);
        expect(Array.map(workspaces, ({ kind, role }) => [kind, role])).toEqual([
          ["personal", "owner"],
        ]);
        const deeAccounts = yield* accountsOf(dee);
        expect(deeAccounts).toEqual(["cloudflare"]);
      }),
  );

  it.effect(
    "Cloudflare's authorization URL asks for user-details.read alone, with PKCE, and the token request sends no secret",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        yield* stubProviders;
        const laptop = browser();
        const started = yield* startSignIn(laptop, "cloudflare");
        const { url } = yield* Effect.flatMap(
          Effect.promise(() => started.json()),
          Schema.decodeUnknownEffect(SignInReply),
        );
        const query = new URL(url).searchParams;
        expect(query.get("scope")).toBe("user-details.read");
        expect(query.get("code_challenge_method")).toBe("S256");
        expect(
          String.isNonEmpty(
            Option.getOrElse(Option.fromNullOr(query.get("code_challenge")), () => ""),
          ),
        ).toBe(true);

        yield* Ref.set(tokenRequests, []);
        yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-eve", address("eve")));
        const requests = yield* Ref.get(tokenRequests);
        const sent = yield* Effect.fromOption(Array.last(requests));
        expect(sent.form.has("client_secret")).toBe(false);
        expect(sent.form.get("client_id")).toBe("stub-cloudflare");
        const verifier = sent.form.get("code_verifier");
        expect(Predicate.isString(verifier) && String.isNonEmpty(verifier)).toBe(true);
        expect(sent.authorization).toEqual(Option.none());
      }),
  );

  it.effect(
    "a Cloudflare callback that carries an error, even a blank one or one without a code, signs no one in",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        yield* stubProviders;
        const gil = address("gil");
        const before = yield* mailCount;
        const code = cloudflareCode("cf-gil", gil);
        const answers = yield* Effect.forEach(
          [{ code, error: "" }, { code, error: "access_denied" }, { error: "access_denied" }],
          (params) => callbackWith(browser(), "cloudflare", params),
        );
        expect(Array.map(answers, startsSession)).toEqual([false, false, false]);
        expect(Array.map(answers, errorOf)).toEqual([
          Option.some("access_denied"),
          Option.some("access_denied"),
          Option.some("access_denied"),
        ]);
        const gils = yield* usersWith(gil);
        expect(gils).toEqual([]);
        const after = yield* mailCount;
        expect(after).toBe(before);
      }),
  );

  it.effect("a retried first sign-in in the same browser leaves the earlier link working", () =>
    Effect.gen(function* () {
      yield* migrate;
      yield* stubProviders;
      const ida = address("ida");
      const laptop = browser();
      yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-ida", ida));
      const earlier = yield* lastLink(ida);
      yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-ida", ida));
      const opened = yield* visit(laptop, earlier);
      expect(startsSession(opened)).toBe(true);
      const idaAccounts = yield* accountsOf(ida);
      expect(idaAccounts).toEqual(["cloudflare"]);
    }),
  );

  it.effect("a link mailed before Cloudflare was turned off signs no one in", () =>
    Effect.gen(function* () {
      yield* migrate;
      yield* stubProviders;
      const hal = address("hal");
      const laptop = browser();
      yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-hal", hal));
      const link = yield* lastLink(hal);
      // The same browser, at the same site after its operator took `cloudflare` out of `PRDDD_AUTH`.
      const turnedOff = { cookies: laptop.cookies, deployment: deployedWith("email") };
      const refused = yield* visit(turnedOff, link);
      expect(startsSession(refused)).toBe(false);
      expect(errorOf(refused)).toEqual(Option.some("INVALID_TOKEN"));
      const hals = yield* usersWith(hal);
      expect(hals).toEqual([]);
    }),
  );

  it.effect.prop(
    "a Cloudflare sign-in or link that names a scope of its own is refused with 400",
    [Schema.NonEmptyArray(Schema.String)],
    ([scopes]) =>
      Effect.gen(function* () {
        yield* migrate;
        yield* stubProviders;
        const refused = yield* startSignIn(browser(), "cloudflare", { scopes });
        const signedIn = browser();
        yield* signInWith(signedIn, "github", address("lee"));
        const link = yield* postJson(signedIn, "/api/auth/link-social", {
          provider: "cloudflare",
          callbackURL: "/",
          disableRedirect: true,
          scopes,
        });
        expect([refused.status, link.status]).toEqual([400, 400]);
      }),
    { arbitrary: { runs: 10 } },
  );
});

layer(services)("a deployment whose only way in is Cloudflare", (it) => {
  it.effect("signs in with Cloudflare by its mailed link, and refuses a magic link", () =>
    Effect.gen(function* () {
      yield* migrate;
      yield* stubProviders;
      const fay = address("fay");
      const laptop = browser(cloudflareOnly);
      const ways = yield* visit(laptop, "/api/sign-in-ways");
      const offered = yield* Effect.promise(() => ways.json());
      expect(offered).toEqual({ ways: ["cloudflare"] });
      const first = yield* signInWith(laptop, "cloudflare", cloudflareCode("cf-fay", fay));
      expect(startsSession(first)).toBe(false);
      const link = yield* lastLink(fay);
      const opened = yield* visit(laptop, link);
      expect(startsSession(opened)).toBe(true);
      const fayMe = yield* me(laptop);
      expect(fayMe.user.email).toBe(fay);
      const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
        email: address("gus"),
        callbackURL: "/",
      });
      const magic = yield* visit(browser(cloudflareOnly), "/api/auth/sign-in/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body,
      });
      expect(magic.status).toBe(404);
    }),
  );
});
