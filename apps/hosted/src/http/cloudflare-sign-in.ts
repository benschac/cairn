import type { CloudflareSignInNotice } from "@prddd/contract/hosted";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { expireCookie, setSessionCookie } from "better-auth/cookies";
import { generateRandomString } from "better-auth/crypto";
import { revokeUnprovenAccountAccess } from "better-auth/db";
import { getOAuthCallbackPath, parseState } from "better-auth/oauth2";
import { Array, DateTime, Effect, Option, Predicate, Schema, String } from "effect";

/** Better Auth's id of Cloudflare's provider, and the account rows it writes. */
const PROVIDER = "cloudflare";

/** How long a pending link and its cookie last: as long as a magic link. */
const LINK_SECONDS = 300;

/** The cookie that names the browser a first Cloudflare sign-in started in. */
const BROWSER_COOKIE = "cloudflare_sign_in";

/** The row of Better Auth's verification table that holds the pending link a token names. */
const identifierOf = (token: string) => `cloudflare-sign-in:${token}`;

/**
 * A first Cloudflare sign-in waiting for its email to be confirmed: the Cloudflare account, the email
 * and name it reported, the browser it started in, and where that browser goes after.
 */
const PendingLink = Schema.Struct({
  accountId: Schema.NonEmptyString,
  browser: Schema.NonEmptyString,
  callbackURL: Schema.String,
  email: Schema.NonEmptyString,
  errorURL: Schema.String,
  name: Schema.String,
});
const PendingLinkJson = Schema.fromJsonString(PendingLink);

/** What Cloudflare's `/user` answered that a pending link keeps. */
const CloudflareProfile = Schema.Struct({
  id: Schema.NonEmptyString,
  email: Schema.NonEmptyString,
});

/**
 * A Cloudflare callback with a code and a state, which Better Auth would exchange for a sign-in. A
 * callback without both is one Better Auth refuses before it exchanges anything.
 */
const CallbackQuery = Schema.Struct({
  code: Schema.NonEmptyString,
  state: Schema.NonEmptyString,
  error: Schema.optional(Schema.String),
});

/** A request to sign in with, or link, Cloudflare that names a scope of its own. */
const ScopedRequest = Schema.Struct({
  provider: Schema.Literal(PROVIDER),
  scopes: Schema.NonEmptyArray(Schema.String),
});

const ConfirmQuery = Schema.Struct({ token: Schema.NonEmptyString });

const LINK_SENT: CloudflareSignInNotice = "cloudflare_link_sent";
const OTHER_BROWSER: CloudflareSignInNotice = "cloudflare_other_browser";

/** `url`, read against the site's `base`, with `error` set to `code`. */
const withError = (url: string, base: string, code: string) => {
  const target = new URL(url, base);
  target.searchParams.set("error", code);
  return target.toString();
};

export interface CloudflareSignInOptions {
  /** Whether `PRDDD_AUTH` names `cloudflare`: a link mailed before it was turned off then signs no one in. */
  readonly enabled: boolean;
  /** Mails `email` the link that confirms a first Cloudflare sign-in. */
  readonly sendLink: (email: string, url: string) => Promise<void>;
}

/** The request contexts the hooks and the endpoint are given, which carry Better Auth's own context. */
type Middleware = Parameters<typeof createAuthMiddleware>[0];
type HookContext = Parameters<Extract<Middleware, (...args: never) => unknown>>[0];

/**
 * Cloudflare's callback, taken over from Better Auth's. Cloudflare's `/user` does not say whether
 * the email is confirmed, so an account seen for the first time signs no one in and creates no one:
 * it records a pending link, names it in a cookie in this browser and mails the email a link to
 * `GET /api/cloudflare-sign-in/confirm`. An account already linked signs its user in.
 */
const cloudflareCallback = Effect.fn("cloudflareCallback")(function* (
  ctx: HookContext,
  options: CloudflareSignInOptions,
) {
  const query = Schema.decodeUnknownOption(CallbackQuery)(ctx.query);
  // Better Auth sends a callback without a code or a state back with an error, and signs no one in.
  // Every other callback is handled here, so none reaches Better Auth's own sign-in.
  if (Option.isNone(query)) return yield* Effect.void;
  const state = yield* Effect.promise(() => parseState(ctx));
  const errorURL = Option.getOrElse(Option.fromNullishOr(state.errorURL), () => "/");
  const refuse = (code: string) =>
    Effect.fail(ctx.redirect(withError(errorURL, ctx.context.baseURL, code)));
  // Cloudflare's error, even a blank one, ends the sign-in: only a callback without one is exchanged.
  if (Predicate.isNotUndefined(query.value.error))
    return yield* refuse(
      String.isNonEmpty(query.value.error) ? query.value.error : "access_denied",
    );
  // Linking Cloudflare to a signed-in user would trust the email Cloudflare did not confirm.
  if (Predicate.isNotUndefined(state.link)) return yield* refuse("unable_to_link_account");
  const provider = yield* Effect.fromOption(
    Array.findFirst(ctx.context.socialProviders, (each) => each.id === PROVIDER),
  ).pipe(Effect.catch(() => refuse("provider_not_found")));
  const tokens = yield* Effect.tryPromise(() =>
    provider.validateAuthorizationCode({
      code: query.value.code,
      codeVerifier: state.codeVerifier,
      redirectURI: `${ctx.context.baseURL}${getOAuthCallbackPath(provider)}`,
    }),
  ).pipe(
    Effect.map(Option.fromNullOr),
    Effect.flatMap(Effect.fromOption),
    Effect.catch(() => refuse("invalid_code")),
  );
  const info = yield* Effect.tryPromise(() => provider.getUserInfo(tokens)).pipe(
    Effect.map(Option.fromNullishOr),
    Effect.flatMap(Effect.fromOption),
    Effect.catch(() => refuse("unable_to_get_user_info")),
  );
  const profile = yield* Schema.decodeUnknownEffect(CloudflareProfile)(info.data).pipe(
    Effect.catch(() => refuse("unable_to_get_user_info")),
  );
  const owner = yield* Effect.promise(() =>
    ctx.context.internalAdapter.findAccountOwnerByKey({
      providerId: PROVIDER,
      accountId: profile.id,
    }),
  );
  if (Predicate.isNotNull(owner)) {
    if (owner.kind !== "owned") return yield* refuse("unable_to_link_account");
    const session = yield* Effect.promise(() =>
      ctx.context.internalAdapter.createSession(owner.user.id),
    );
    yield* Effect.promise(() => setSessionCookie(ctx, { session, user: owner.user }));
    return yield* Effect.fail(ctx.redirect(state.callbackURL));
  }
  const cookie = ctx.context.createAuthCookie(BROWSER_COOKIE, { maxAge: LINK_SECONDS });
  // A browser that signed in before, and is still waiting for that link, keeps its name, so a retry
  // does not stop the earlier link from working in it.
  const held = yield* Effect.promise(() => ctx.getSignedCookie(cookie.name, ctx.context.secret));
  const browser = Option.getOrElse(
    Option.filter(
      Option.fromNullishOr(held),
      (name): name is string => Predicate.isString(name) && String.isNonEmpty(name),
    ),
    () => generateRandomString(32, "a-z", "A-Z", "0-9"),
  );
  const token = generateRandomString(32, "a-z", "A-Z", "0-9");
  const now = yield* DateTime.now;
  const value = yield* Schema.encodeEffect(PendingLinkJson)({
    accountId: profile.id,
    browser,
    callbackURL: state.callbackURL,
    email: profile.email,
    errorURL,
    name: Option.getOrElse(Option.fromNullishOr(info.user.name), () => ""),
  }).pipe(Effect.orDie);
  yield* Effect.promise(() =>
    ctx.context.internalAdapter.createVerificationValue({
      identifier: identifierOf(token),
      value,
      expiresAt: DateTime.toDate(DateTime.add(now, { seconds: LINK_SECONDS })),
    }),
  );
  yield* Effect.promise(() =>
    ctx.setSignedCookie(cookie.name, browser, ctx.context.secret, cookie.attributes),
  );
  const link = new URL("/api/cloudflare-sign-in/confirm", ctx.context.baseURL);
  link.searchParams.set("token", token);
  yield* Effect.promise(() => options.sendLink(profile.email, link.toString()));
  return yield* refuse(LINK_SENT);
});

/**
 * `GET /api/cloudflare-sign-in/confirm?token=…`: the link a first Cloudflare sign-in mailed. In the
 * browser that holds the pending link's cookie it signs in the user with that email, or signs them up,
 * and links the Cloudflare account. In any other browser it signs no one in and keeps the link.
 */
const confirm = Effect.fn("confirmCloudflareSignIn")(function* (
  ctx: HookContext,
  options: CloudflareSignInOptions,
) {
  const home = new URL("/", ctx.context.baseURL).toString();
  const invalid = () => Effect.fail(ctx.redirect(withError(home, home, "INVALID_TOKEN")));
  if (!options.enabled) return yield* invalid();
  const { token } = yield* Schema.decodeUnknownEffect(ConfirmQuery)(ctx.query).pipe(
    Effect.catch(invalid),
  );
  const identifier = identifierOf(token);
  const now = yield* DateTime.now;
  const found = yield* Effect.promise(() =>
    ctx.context.internalAdapter.findVerificationValue(identifier),
  );
  const pending = yield* Effect.fromOption(
    Option.filter(Option.fromNullOr(found), (row) =>
      DateTime.isLessThan(now, DateTime.fromDateUnsafe(row.expiresAt)),
    ),
  ).pipe(
    Effect.flatMap((row) => Schema.decodeUnknownEffect(PendingLinkJson)(row.value)),
    Effect.catch(invalid),
  );
  const cookie = ctx.context.createAuthCookie(BROWSER_COOKIE, { maxAge: LINK_SECONDS });
  const browser = yield* Effect.promise(() => ctx.getSignedCookie(cookie.name, ctx.context.secret));
  // A mail that reached someone who did not start the sign-in attaches nothing to their user.
  if (browser !== pending.browser)
    return yield* Effect.fail(ctx.redirect(withError(pending.errorURL, home, OTHER_BROWSER)));
  const consumed = yield* Effect.promise(() =>
    ctx.context.internalAdapter.consumeVerificationValue(identifier),
  );
  if (Predicate.isNull(consumed)) return yield* invalid();
  const refuse = (code: string) =>
    Effect.fail(ctx.redirect(withError(pending.errorURL, home, code)));
  const owner = yield* Effect.promise(() =>
    ctx.context.internalAdapter.findAccountOwnerByKey({
      providerId: PROVIDER,
      accountId: pending.accountId,
    }),
  );
  // Between the first sign-in and now, the account may have been linked to someone with another
  // email. That is refused before any user is made or changed.
  const linkedElsewhere =
    Predicate.isNotNull(owner) &&
    (owner.kind !== "owned" ||
      String.toLowerCase(owner.user.email) !== String.toLowerCase(pending.email));
  if (linkedElsewhere) return yield* refuse("account_already_linked_to_different_user");
  const existing = yield* Effect.promise(() =>
    ctx.context.internalAdapter.findUserByEmail(pending.email),
  );
  // Following the link proves the mailbox, as a magic link does, so an existing user whose email
  // was never confirmed keeps no access from before.
  const user = yield* Option.match(Option.fromNullOr(existing), {
    onNone: () =>
      Effect.promise(() =>
        ctx.context.internalAdapter.createUser(
          { email: pending.email, emailVerified: true, name: pending.name },
          { method: "oauth", oauth: { providerId: PROVIDER } },
        ),
      ),
    onSome: ({ user: known }) =>
      known.emailVerified
        ? Effect.succeed(known)
        : Effect.promise(() => revokeUnprovenAccountAccess(ctx, known.id)).pipe(
            Effect.map(Option.fromNullOr),
            Effect.flatMap(Effect.fromOption),
            Effect.catch(() => refuse("user_not_found")),
          ),
  });
  if (Predicate.isNull(owner))
    yield* Effect.promise(() =>
      ctx.context.internalAdapter.linkAccount({
        accountId: pending.accountId,
        providerId: PROVIDER,
        userId: user.id,
      }),
    );
  const session = yield* Effect.promise(() => ctx.context.internalAdapter.createSession(user.id));
  yield* Effect.promise(() => setSessionCookie(ctx, { session, user }));
  expireCookie(ctx, cookie);
  return yield* Effect.fail(ctx.redirect(pending.callbackURL));
});

/** Better Auth's hooks match on the endpoint's path, and the callback's provider is a path parameter. */
const isCloudflareCallback = (context: { readonly path?: string; readonly params?: unknown }) =>
  context.path === "/callback/:id" &&
  Predicate.hasProperty(context.params, "id") &&
  context.params.id === PROVIDER;

/**
 * Sign-in with Cloudflare, as a Better Auth plugin. Better Auth adds any scope a request names to the
 * provider's `user-details.read`, so a Cloudflare sign-in or link that names one is refused with
 * `400` before Better Auth reads it. The callback is taken over (`cloudflareCallback`), and the
 * confirmation link's endpoint is server-only: the Worker serves it at its own path.
 */
export const cloudflareSignIn = (options: CloudflareSignInOptions) =>
  ({
    id: "prddd-cloudflare-sign-in",
    hooks: {
      before: [
        {
          matcher: (context) =>
            context.path === "/sign-in/social" || context.path === "/link-social",
          handler: createAuthMiddleware((ctx) =>
            Effect.runPromise(
              Schema.is(ScopedRequest)(ctx.body)
                ? Effect.fail(
                    new APIError("BAD_REQUEST", {
                      message: "A Cloudflare sign-in asks for user-details.read and nothing else.",
                    }),
                  )
                : Effect.void,
            ),
          ),
        },
        {
          matcher: isCloudflareCallback,
          handler: createAuthMiddleware((ctx) =>
            Effect.runPromise(cloudflareCallback(ctx, options)),
          ),
        },
      ],
    },
    endpoints: {
      confirmCloudflareSignIn: createAuthEndpoint.serverOnly(
        { method: "GET", requireHeaders: true },
        (ctx) => Effect.runPromise(confirm(ctx, options)),
      ),
    },
  }) satisfies BetterAuthPlugin;
