import { BetterAuth, Database } from "@alchemy.run/better-auth";
import { Slug } from "@prddd/contract";
import {
  Authentication,
  CurrentUser,
  MyWorkspace,
  Unauthenticated,
  User,
  UserId,
  Way,
  newId,
  randomId,
  type Workspace,
} from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { APIError } from "better-auth/api";
import { bearer, deviceAuthorization, magicLink, organization } from "better-auth/plugins";
import type { SocialProviders } from "better-auth/social-providers";
import {
  Array,
  Context,
  DateTime,
  Effect,
  HashSet,
  Layer,
  Match,
  Option,
  Redacted,
  Schema,
  Scope,
  String,
} from "effect";
import {
  Cookies,
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { kindsOfOrganization, personalWorkspaceOf, usersWithId } from "./d1/queries.ts";
import { presentSecret, decodeDeployment, SettingsInvalid } from "./config.ts";
export { SettingsInvalid } from "./config.ts";
import { HostedEnv } from "./env.ts";
import { cloudflareSignIn } from "./http/cloudflare-sign-in.ts";
import { Mailer, type Mail } from "./mailer.ts";

/** What the deployment's settings say about accounts. */
export interface AccountSettingsShape {
  /** The site's origin: `PRDDD_ORIGIN`, or `https://<PRDDD_DOMAIN>`. Sign-in links and OAuth callbacks point here. */
  readonly origin: string;
  /** Signs the session cookies. */
  readonly secret: Redacted.Redacted;
  readonly ways: HashSet.HashSet<Way>;
  /** The OAuth apps of the ways that are on, as Better Auth takes them. */
  readonly socialProviders: SocialProviders;
  /** `managed` puts a workspace on the free plan, `off` on `self-hosted`. */
  readonly billing: "managed" | "off";
}

export class AccountSettings extends Context.Service<AccountSettings, AccountSettingsShape>()(
  "@prddd/hosted/AccountSettings",
) {
  /** Decodes the settings from the Worker's bindings. */
  static readonly layer = Layer.effect(
    AccountSettings,
    Effect.gen(function* () {
      const bindings = yield* HostedEnv;
      const { billing, origin, ways } = yield* decodeDeployment(bindings);
      if (!presentSecret(bindings.AUTH_SECRET))
        return yield* new SettingsInvalid({ message: "AUTH_SECRET is required." });
      const github = {
        clientId: bindings.GITHUB_CLIENT_ID,
        clientSecret: bindings.GITHUB_CLIENT_SECRET,
        enabled: HashSet.has(ways, "github"),
      };
      const google = {
        clientId: bindings.GOOGLE_CLIENT_ID,
        clientSecret: bindings.GOOGLE_CLIENT_SECRET,
        enabled: HashSet.has(ways, "google"),
      };
      // A public client: an ID and no secret, so the token request goes with PKCE alone. Its one scope
      // is the provider's default, `user-details.read`, which reaches none of the person's accounts.
      const cloudflare = {
        clientId: bindings.PRDDD_CLOUDFLARE_CLIENT_ID,
        enabled: HashSet.has(ways, "cloudflare"),
      };
      return AccountSettings.of({
        billing,
        origin,
        secret: Redacted.make(bindings.AUTH_SECRET),
        socialProviders: { github, google, cloudflare },
        ways,
      });
    }),
  );
}

/** The plan a workspace is on before any subscription: free under managed billing, else self-hosted. */
export const planOf = (billing: AccountSettingsShape["billing"]): Slug =>
  Slug.make(
    Match.value(billing).pipe(
      Match.when("managed", () => "free"),
      Match.when("off", () => "self-hosted"),
      Match.exhaustive,
    ),
  );

/** The name a personal workspace takes: `<name>'s workspace`, the email's local part for a person with no name. */
export const personalWorkspaceName = (user: { readonly name: string; readonly email: string }) => {
  const name = String.isNonEmpty(String.trim(user.name))
    ? String.trim(user.name)
    : Option.getOrElse(Array.head(String.split(user.email, "@")), () => user.email);
  return `${String.slice(0, 68)(name)}'s workspace`;
};

/**
 * The slug of a workspace's organization. A personal workspace's comes from its owner, and Better
 * Auth's slugs are unique, so the database holds at most one personal workspace per person.
 */
const organizationSlug = (owner: UserId, kind: Workspace["kind"], id: string) =>
  Match.value(kind).pipe(
    Match.when("personal", () => `personal-${owner}`),
    Match.when("team", () => id),
    Match.exhaustive,
  );

/**
 * A new workspace with `owner` as its owner, in one D1 batch: Better Auth's organization and
 * membership, the `workspaces` row with prddd's ID and kind, and the `usage` row.
 */
export const createWorkspace = Effect.fn("createWorkspace")(function* (input: {
  readonly owner: UserId;
  readonly kind: Workspace["kind"];
  readonly name: string;
}) {
  const sql = yield* D1Client.D1Client;
  const settings = yield* AccountSettings;
  const id = yield* newId.workspace;
  const organizationId = yield* Effect.sync(() => randomId("org"));
  const memberId = yield* Effect.sync(() => randomId("mem"));
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  yield* sql.batch([
    sql`insert into organization (id, name, slug, createdAt) values (${organizationId}, ${input.name}, ${organizationSlug(input.owner, input.kind, id)}, ${at})`,
    sql`insert into member (id, organizationId, userId, role, createdAt) values (${memberId}, ${organizationId}, ${input.owner}, 'owner', ${at})`,
    sql`insert into workspaces (id, organization_id, kind, name, created_at) values (${id}, ${organizationId}, ${input.kind}, ${input.name}, ${at})`,
    sql`insert into usage (workspace_id, members, prds, private_prds, public_prds) values (${id}, 1, 0, 0, 0)`,
  ]);
  return yield* Schema.decodeEffect(MyWorkspace)({
    createdAt: at,
    id,
    kind: input.kind,
    name: input.name,
    plan: planOf(settings.billing),
    role: "owner",
  });
});

/** Whether `owner` has a personal workspace. */
const hasPersonalWorkspace = Effect.fn("hasPersonalWorkspace")(function* (owner: UserId) {
  const existing = yield* personalWorkspaceOf(owner);
  return Option.isSome(existing);
});

/**
 * The personal workspace of a person who has just signed up. It checks for one first, so running it
 * again creates nothing. Two sign-ins at once can both pass that check; the second batch then breaks
 * the organization slug's uniqueness and rolls back, and finding the first one's workspace settles it.
 */
export const ensurePersonalWorkspace = Effect.fn("ensurePersonalWorkspace")(function* (user: {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}) {
  const owner = UserId.make(user.id);
  if (yield* hasPersonalWorkspace(owner)) return;
  yield* createWorkspace({ owner, kind: "personal", name: personalWorkspaceName(user) }).pipe(
    Effect.asVoid,
    Effect.catchTag("SqlError", (error) =>
      Effect.flatMap(hasPersonalWorkspace(owner), (exists) =>
        exists ? Effect.void : Effect.fail(error),
      ),
    ),
  );
});

/** `ensurePersonalWorkspace` for the user with this ID. */
export const ensurePersonalWorkspaceOf = Effect.fn("ensurePersonalWorkspaceOf")(function* (
  userId: string,
) {
  const users = yield* usersWithId(userId);
  yield* Effect.forEach(users, ensurePersonalWorkspace, { discard: true });
});

/** Whether an organization is a personal workspace, which has one member and invites no one. */
const isPersonal = Effect.fn("isPersonal")(function* (organizationId: string) {
  const rows = yield* kindsOfOrganization(organizationId);
  return Array.some(rows, (row) => row.kind === "personal");
});

/** The email that carries a sign-in link. */
export const signInMail = (to: string, url: string): Mail => ({
  html: `<p><a href="${String.replaceAll("&", "&amp;")(url)}">Sign in to prddd</a></p><p>The link works once and expires in five minutes. If you did not ask for it, ignore this email.</p>`,
  subject: "Sign in to prddd",
  text: `Sign in to prddd:\n\n${url}\n\nThe link works once and expires in five minutes. If you did not ask for it, ignore this email.\n`,
  to,
});

/**
 * The session cookie's options for an origin. It is `Secure` only on an `https` origin: a browser does
 * not keep a `Secure` cookie set by `http://localhost`, which a local run serves from. A cookie is not
 * scoped by port, so each `http` origin names its cookie after its host and port, and two local stacks
 * open in one browser keep their own sessions. A deployed site keeps Better Auth's names.
 */
export const cookieOptions = (origin: string) =>
  Option.match(Schema.decodeOption(Schema.URLFromString)(origin), {
    onNone: () => ({ useSecureCookies: true }),
    onSome: (url) =>
      url.protocol === "https:"
        ? { useSecureCookies: true }
        : {
            useSecureCookies: false,
            cookiePrefix: `prddd-${String.replaceAll(/[^A-Za-z0-9.]/gu, "-")(url.host)}`,
          },
  });

/** The email that carries the link confirming a first Cloudflare sign-in. */
export const cloudflareLinkMail = (to: string, url: string): Mail => ({
  html: `<p><a href="${String.replaceAll("&", "&amp;")(url)}">Finish signing in to prddd with Cloudflare</a></p><p>Open the link in the browser where you signed in with Cloudflare. It works once and expires in five minutes. If you did not sign in, ignore this email.</p>`,
  subject: "Finish signing in to prddd with Cloudflare",
  text: `Finish signing in to prddd with Cloudflare:\n\n${url}\n\nOpen the link in the browser where you signed in with Cloudflare. It works once and expires in five minutes. If you did not sign in, ignore this email.\n`,
  to,
});

const SIGN_IN_PATHS = ["/sign-in/magic-link", "/magic-link/verify"];

/**
 * The organization plugin's routes that would change a workspace without its `workspaces` and
 * `usage` rows: a rename, a deletion, and a role change, which also takes a list of roles where
 * prddd's `Role` is one. They stay off until a route keeps the rows in step.
 *
 * Membership is off too until prddd's own member and invitation routes (see
 * spec.hosted-launch.members-and-invitations) do it with prddd's rows: removing or leaving keeps the
 * person's document grants, and an invitation can carry several roles, which `Role` cannot hold.
 */
const UNGUARDED_ORGANIZATION_PATHS = [
  "/organization/update",
  "/organization/delete",
  "/organization/update-member-role",
  "/organization/remove-member",
  "/organization/leave",
  "/organization/invite-member",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  "/organization/cancel-invitation",
  "/organization/get-invitation",
  "/organization/list-invitations",
  "/organization/list-user-invitations",
];

/** What Better Auth calls back into: each runs an effect outside any fiber and settles when it ends. */
export interface AuthCallbacks {
  readonly userCreated: (user: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
  }) => Promise<void>;
  /** Makes the personal workspace of a signed-in person who has none, as after a failed sign-up. */
  readonly sessionCreated: (userId: string) => Promise<void>;
  readonly sendSignInLink: (email: string, url: string) => Promise<void>;
  /** Mails the link that confirms a first Cloudflare sign-in (see `cloudflareSignIn`). */
  readonly sendCloudflareLink: (email: string, url: string) => Promise<void>;
  /** At most one member in a personal workspace; the plugin's default of 100 in a team one. */
  readonly membershipLimit: (organizationId: string) => Promise<number>;
  /** Rejects with a `403` `APIError` for a personal workspace, which invites no one. */
  readonly checkInvitation: (organizationId: string) => Promise<void>;
}

/**
 * Better Auth's options for these settings, apart from the database: GitHub, Google, Cloudflare and
 * a magic link that works once for five minutes; linking only on a provider-confirmed email, and a
 * Cloudflare account only once its email is confirmed by a mailed link; workspaces on the
 * organization plugin; and device authorization for `prd connect`.
 */
export const authOptions = (settings: AccountSettingsShape, callbacks: AuthCallbacks) => ({
  basePath: "/api/auth",
  baseURL: settings.origin,
  secret: settings.secret,
  advanced: cookieOptions(settings.origin),
  disabledPaths: Array.appendAll(
    UNGUARDED_ORGANIZATION_PATHS,
    HashSet.has(settings.ways, "email") ? [] : SIGN_IN_PATHS,
  ),
  socialProviders: settings.socialProviders,
  account: {
    // One person is one user: a sign-in joins the user with its email only when the provider
    // confirmed that email. No provider is trusted to link an email it has not confirmed.
    accountLinking: { enabled: true, trustedProviders: [], requireLocalEmailVerified: true },
  },
  databaseHooks: {
    user: { create: { after: callbacks.userCreated } },
    session: {
      create: {
        after: (session: { readonly userId: string }) => callbacks.sessionCreated(session.userId),
      },
    },
  },
  plugins: [
    magicLink({
      expiresIn: 300,
      storeToken: "hashed",
      sendMagicLink: ({ email, url }) => callbacks.sendSignInLink(email, url),
    }),
    organization({
      // A workspace is made by `POST /api/workspaces` or at sign-up, with its `workspaces` row.
      allowUserToCreateOrganization: false,
      disableOrganizationDeletion: true,
      membershipLimit: (_user, org) => callbacks.membershipLimit(org.id),
      organizationHooks: {
        beforeCreateInvitation: ({ organization: org }) => callbacks.checkInvitation(org.id),
      },
    }),
    // `prd connect` signs in once through the browser (see spec.hosted-launch.cairn-connect), and
    // sends the session token it is given as a bearer token.
    deviceAuthorization({ verificationUri: "/device", expiresIn: "10m", interval: "5s" }),
    bearer(),
    cloudflareSignIn({
      enabled: HashSet.has(settings.ways, "cloudflare"),
      sendLink: callbacks.sendCloudflareLink,
    }),
  ],
});

/**
 * Better Auth with its tables in D1, through Alchemy's Better Auth integration. The database layer is
 * the Worker's own D1 binding: its tables come from the numbered D1 migrations, so Better Auth's own
 * deploy-time migration is not registered.
 */
const makeAuth = Effect.gen(function* () {
  const settings = yield* AccountSettings;
  const mailer = yield* Mailer;
  // Better Auth calls its hooks and its mail callback outside any fiber.
  const context = yield* Effect.context<D1Client.D1Client | AccountSettings>();
  // Only the services the callbacks use go along, not the scope this layer is built in.
  const run = Effect.runPromiseWith(Context.pick(D1Client.D1Client, AccountSettings)(context));
  return yield* BetterAuth(
    authOptions(settings, {
      checkInvitation: (organizationId) =>
        run(
          Effect.flatMap(isPersonal(organizationId), (personal) =>
            personal
              ? Effect.fail(
                  new APIError("FORBIDDEN", {
                    message: "A personal workspace has one member and invites no one.",
                  }),
                )
              : Effect.void,
          ),
        ),
      membershipLimit: (organizationId) =>
        run(Effect.map(isPersonal(organizationId), (personal) => (personal ? 1 : 100))),
      sendSignInLink: (email, url) => run(mailer.send(signInMail(email, url))),
      sendCloudflareLink: (email, url) => run(mailer.send(cloudflareLinkMail(email, url))),
      sessionCreated: (userId) => run(ensurePersonalWorkspaceOf(userId)),
      userCreated: (user) => run(ensurePersonalWorkspace(user)),
    }),
  );
});

/** Better Auth's database is the Worker's D1 binding. */
const D1Database = Layer.effect(
  Database,
  Effect.map(Effect.service(HostedEnv), (env) =>
    Database.of({ provider: "sqlite", runtime: Effect.succeed(env.DB) }),
  ),
);

/**
 * Sign-in, built once per isolate from Alchemy's Better Auth integration; each request gets its own
 * Better Auth instance from it, in the request's scope.
 *
 * @effect-expect-leaking HttpServerRequest | Scope
 */
export class Auth extends Context.Service<
  Auth,
  {
    /** Better Auth's response to a request under `/api/auth/`, cookies and redirects included. */
    readonly fetch: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      HttpServerRequest.HttpServerRequest | Scope.Scope
    >;
    /**
     * The request's signed-in person, or none, when their session ends, and the cookies Better Auth
     * set while reading the session: a refreshed session token once the session is past its update
     * age, or a cleared one.
     */
    readonly session: Effect.Effect<
      {
        readonly user: Option.Option<User>;
        readonly expiresAt: Option.Option<DateTime.Utc>;
        readonly cookies: Cookies.Cookies;
      },
      never,
      HttpServerRequest.HttpServerRequest
    >;
    /**
     * `GET /api/cloudflare-sign-in/confirm`: the link a first Cloudflare sign-in mailed, answered by
     * `cloudflareSignIn`'s server-only endpoint with its redirect and cookies.
     */
    readonly confirmCloudflareSignIn: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      HttpServerRequest.HttpServerRequest
    >;
  }
>()("@prddd/hosted/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const auth = yield* makeAuth;
      return Auth.of({
        // Alchemy's `RuntimeContext` only marks code that runs in a deployed Worker; it holds nothing.
        fetch: auth.fetch.pipe(Effect.orDie, Effect.provide(RuntimeContext.phantom)),
        session: Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const { headers } = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
          const instance = yield* auth.auth;
          // Alchemy's `getSession` drops the headers Better Auth sets, so ask for them.
          const read = yield* Effect.promise(() =>
            instance.api.getSession({ headers, returnHeaders: true }),
          );
          const signedIn = yield* Option.match(Option.fromNullOr(read.response), {
            onNone: () => Effect.succeedNone,
            onSome: ({ user }) =>
              Schema.decodeEffect(User)({
                email: user.email,
                id: user.id,
                image: Option.getOrNull(Option.fromNullishOr(user.image)),
                name: user.name,
              }).pipe(Effect.orDie, Effect.asSome),
          });
          return {
            cookies: Cookies.fromSetCookie(read.headers.getSetCookie()),
            expiresAt: Option.flatMap(Option.fromNullOr(read.response), ({ session }) =>
              DateTime.make(session.expiresAt),
            ),
            user: signedIn,
          };
        }).pipe(Effect.provide(RuntimeContext.phantom)),
        confirmCloudflareSignIn: Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
          const token = Option.getOrElse(
            Option.fromNullOr(new URL(web.url).searchParams.get("token")),
            () => "",
          );
          const instance = yield* auth.auth;
          const response = yield* Effect.promise(() =>
            instance.api.confirmCloudflareSignIn({
              headers: web.headers,
              query: { token },
              asResponse: true,
            }),
          );
          return HttpServerResponse.fromWeb(response);
        }).pipe(Effect.provide(RuntimeContext.phantom)),
      });
    }),
  ).pipe(Layer.provide(D1Database));
}

/** Better Auth's own routes, under `/api/auth/`, answered with its complete responses. */
export const AuthRoutes = HttpRouter.use((router) =>
  Effect.flatMap(Effect.service(Auth), (auth) => router.add("*", "/api/auth/*", auth.fetch)),
);

/** `GET /api/cloudflare-sign-in/confirm`, prddd's own route, not under Better Auth's `/api/auth/`. */
export const CloudflareConfirmRoute = HttpRouter.use((router) =>
  Effect.flatMap(Effect.service(Auth), (auth) =>
    router.add("GET", "/api/cloudflare-sign-in/confirm", auth.confirmCloudflareSignIn),
  ),
);

/**
 * The session's user as `CurrentUser`; a request without a session is `Unauthenticated`. The
 * response, a failure included, carries the cookies Better Auth set while reading the session, so a
 * browser that only calls the API keeps its session alive.
 */
export const AuthenticationLive = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const auth = yield* Auth;
    return (httpEffect) =>
      Effect.gen(function* () {
        const session = yield* auth.session;
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(HttpServerResponse.mergeCookies(response, session.cookies)),
        );
        const user = yield* Effect.fromOption(session.user).pipe(
          Effect.mapError(() => new Unauthenticated({ message: "Sign in first." })),
        );
        return yield* Effect.provideService(httpEffect, CurrentUser, user);
      });
  }),
);
