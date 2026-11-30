import {
  AgentId,
  Me,
  Principal,
  Unauthenticated,
  newId,
  randomId,
  type DocumentId,
  UserId,
  type WorkspaceId,
} from "@prddd/contract/hosted";
import { Action, Facts, decide, denialOf } from "@prddd/core/policy";
import { expect, layer } from "@effect/vitest";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  Array,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Redacted,
  Ref,
  Schema,
  String,
  Struct,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient, SqlSchema } from "effect/sql";

import { AccountSettings, Auth } from "../src/auth.ts";
import { HostedEnv } from "../src/env.ts";
import { authorize, authorizeRead, loadFacts } from "../src/facts.ts";
import { ReportedFailures } from "../src/http/reported-failures.ts";
import { Routes } from "../src/http/routes.ts";
import { Mailer, type Mail } from "../src/mailer.ts";
import { Principals, SECRET_BYTES, agentToken, secretHashOf } from "../src/principal.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      readonly MIGRATIONS: D1Migration[];
    }
  }
}

const origin = "https://hosted.test";

/** What `GET /principal` answers: the request's principal, or the refusal resolving it gave. */
const Answer = Schema.Union([Principal, Unauthenticated]);

/** A route that answers with the principal `Principals` resolves for the request. */
const PrincipalProbe = HttpRouter.use((router) =>
  Effect.flatMap(Effect.service(Principals), (principals) =>
    router.add(
      "GET",
      "/principal",
      principals.current.pipe(
        Effect.catch(Effect.succeed),
        Effect.flatMap((answer) => HttpServerResponse.schemaJson(Answer)(answer)),
      ),
    ),
  ),
);

const outbox = Ref.makeUnsafe<ReadonlyArray<Mail>>([]);
const bindings = HostedEnv.layer(env);
const services = Layer.mergeAll(
  bindings,
  AccountSettings.layer.pipe(Layer.provide(bindings)),
  Mailer.test(outbox),
  Digest.layerWebCrypto,
);
const web = HttpRouter.toWebHandler(
  Layer.mergeAll(
    Routes,
    PrincipalProbe.pipe(Layer.provide(Principals.layer), Layer.provide(Auth.layer)),
  ).pipe(Layer.provide(services), Layer.provide(ReportedFailures)),
);

const migrate = Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));

const send = (path: string, headers: Record<string, string> = {}) =>
  Effect.promise(() => web.handler(new Request(`${origin}${path}`, { headers })));

/** The principal `GET /principal` resolves with these headers. */
const principalWith = (headers: Record<string, string>) =>
  Effect.gen(function* () {
    const response = yield* send("/principal", headers);
    expect(response.status).toBe(200);
    const body = yield* Effect.promise(() => response.json());
    // Decoded and encoded again, so the answer compares as plain data.
    const answer = yield* Schema.decodeUnknownEffect(Answer)(body);
    return yield* Schema.encodeEffect(Answer)(answer);
  });

/** The principal resolved for a request with these headers, which must give one. */
const resolve = (headers: Record<string, string>) =>
  Effect.flatMap(principalWith(headers), Schema.decodeUnknownEffect(Principal));

/** How a revoked or unknown agent token is refused, encoded. */
const refusal = {
  code: "unauthenticated",
  message: "This agent's credential was revoked or is unknown.",
};

/** When an agent was last used, read back from D1. */
const lastUsedOf = Effect.fn("lastUsedOf")(function* (id: AgentId) {
  const sql = yield* SqlClient.SqlClient;
  const find = SqlSchema.findOne({
    Request: AgentId,
    Result: Schema.Struct({ last_used_at: Schema.OptionFromNullOr(Schema.String) }),
    execute: (agent) => sql`select last_used_at from agents where id = ${agent}`,
  });
  const row = yield* find(id);
  return row.last_used_at;
});

/** A fresh address for each sign-up, so tests that share the database never share a person. */
const address = (name: string) => `${name}-${randomId("t")}@example.test`;

/** A JSON `POST` to `path`, signed in with `cookie` when one is given. */
const post = (path: string, body: unknown, cookie = "") =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      Effect.promise(() =>
        web.handler(
          new Request(`${origin}${path}`, {
            body: text,
            headers: { "content-type": "application/json", cookie, origin },
            method: "POST",
          }),
        ),
      ),
    ),
  );

/** A response's JSON body decoded with `schema`. */
const bodyOf = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Effect.fn("bodyOf")(function* (response: Response) {
    const body = yield* Effect.promise(() => response.json());
    return yield* Schema.decodeUnknownEffect(schema)(body);
  });

/** Signs `email` in with a magic link and returns the session's cookies and the person's IDs. */
const signIn = Effect.fn("signIn")(function* (email: string) {
  const asked = yield* post("/api/auth/sign-in/magic-link", { callbackURL: "/", email });
  expect(asked.status).toBe(200);
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  const link = yield* Effect.fromOption(
    Array.findFirst(
      String.split(mail.text, "\n"),
      String.startsWith(`${origin}/api/auth/magic-link/verify`),
    ),
  );
  const opened = yield* Effect.promise(() => web.handler(new Request(link)));
  const cookie = Array.join(
    Array.map(opened.headers.getSetCookie(), (each) => Array.headNonEmpty(String.split(each, ";"))),
    "; ",
  );
  const me = yield* Effect.flatMap(send("/api/me", { cookie }), bodyOf(Me));
  const personal = yield* Effect.fromOption(Array.head(me.workspaces));
  return { cookie, userId: me.user.id, workspaceId: personal.id };
});

/**
 * The session token a device authorization gives `prd connect`, approved in the browser by the
 * person signed in with `cookie`, as `prd connect` sends it.
 */
const deviceToken = Effect.fn("deviceToken")(function* (cookie: string) {
  const issued = yield* Effect.flatMap(
    post("/api/auth/device/code", { client_id: "prddd-cli" }),
    bodyOf(Schema.Struct({ device_code: Schema.NonEmptyString, user_code: Schema.NonEmptyString })),
  );
  const claimed = yield* send(
    `/api/auth/device?user_code=${encodeURIComponent(issued.user_code)}`,
    { cookie },
  );
  const approved = yield* post("/api/auth/device/approve", { userCode: issued.user_code }, cookie);
  expect([claimed.status, approved.status]).toEqual([200, 200]);
  const granted = yield* Effect.flatMap(
    post("/api/auth/device/token", {
      client_id: "prddd-cli",
      device_code: issued.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
    bodyOf(Schema.Struct({ access_token: Schema.NonEmptyString })),
  );
  return granted.access_token;
});

const at = "2026-11-28T00:00:00.000Z";

/** An agent of `userId`'s in `workspaceId`, scoped to read and comment on `documentId`, and its token. */
const addAgent = Effect.fn("addAgent")(function* (
  userId: UserId,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  options: { readonly revoked: boolean; readonly scope?: string } = { revoked: false },
) {
  const sql = yield* SqlClient.SqlClient;
  const id = yield* newId.agent;
  const secret = SecureRandom.randomBytesUnsafe(SECRET_BYTES);
  const hash = yield* secretHashOf(secret);
  const scope = Option.getOrElse(
    Option.fromUndefinedOr(options.scope),
    () => `{"actions":["read","comment"],"documents":["${documentId}"]}`,
  );
  const revokedAt = options.revoked ? at : null;
  yield* sql`insert into agents (id, workspace_id, name, for_user, scope, token_hash, created_at, revoked_at)
    values (${id}, ${workspaceId}, 'Builder', ${userId}, ${scope}, ${hash}, ${at}, ${revokedAt})`;
  return { id, token: agentToken(id, secret) };
});

/** A private document in `workspaceId` that gives members `memberAccess`. */
const addDocument = Effect.fn("addDocument")(function* (
  workspaceId: WorkspaceId,
  createdBy: UserId,
  memberAccess = "edit",
) {
  const sql = yield* SqlClient.SqlClient;
  const id = yield* newId.document;
  yield* sql`insert into documents (id, workspace_id, title, visibility, member_access, current_prd, created_by, created_at, updated_at)
    values (${id}, ${workspaceId}, 'Launch', 'private', ${memberAccess}, ${randomId("rev")}, ${createdBy}, ${at}, ${at})`;
  return id;
});

const bearer = (token: Redacted.Redacted) => ({ authorization: `Bearer ${Redacted.value(token)}` });

/** What a handler answers for a denial, as data: its tag and its body. */
const answerOf = (denial: Option.Option<{ readonly code: string; readonly message: string }>) =>
  Option.map(denial, ({ code, message }) => ({ code, message }));

/**
 * Two people, each with their personal workspace, and a private document in the owner's: the
 * facts for the owner and for the other person about it and its workspace, and the other person's
 * facts for a document and a workspace that do not exist.
 */
class Outsider extends Context.Service<
  Outsider,
  { readonly hidden: Facts; readonly missing: Facts; readonly owner: Facts }
>()("test/Outsider") {
  static readonly layer = Layer.effect(
    Outsider,
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const outsider = yield* signIn(address("outsider"));
      const documentId = yield* addDocument(owner.workspaceId, owner.userId);
      const ownerPrincipal = yield* resolve({ cookie: owner.cookie });
      const outsiderPrincipal = yield* resolve({ cookie: outsider.cookie });
      const named = { document: documentId, thread: null, workspace: owner.workspaceId };
      const unknown = {
        document: yield* newId.document,
        thread: null,
        workspace: yield* newId.workspace,
      };
      const [forOwner, hidden, missing] = yield* Effect.all([
        loadFacts(ownerPrincipal, named),
        loadFacts(outsiderPrincipal, named),
        loadFacts(outsiderPrincipal, unknown),
      ]);
      return { hidden: hidden.facts, missing: missing.facts, owner: forOwner.facts };
    }),
  );
}

layer(services)("principals and facts", (it) => {
  it.effect(
    "a session cookie and a device-authorization token give the person; nothing, no one",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        const ada = yield* signIn(address("ada"));
        const token = yield* deviceToken(ada.cookie);
        const byCookie = yield* principalWith({ cookie: ada.cookie });
        const byBearer = yield* principalWith({ authorization: `Bearer ${token}` });
        const nobody = yield* principalWith({});
        expect([byCookie, byBearer, nobody]).toEqual([
          { kind: "user", userId: ada.userId },
          { kind: "user", userId: ada.userId },
          { kind: "anonymous" },
        ]);
      }),
  );

  it.effect.prop(
    "an Authorization header that is not an agent's token gives no one",
    [
      Schema.Literals(["Bearer", "bearer", "Basic", "Token", ""]),
      Schema.String.check(Schema.isPattern(/^([!-bd-~][!-~]{0,59})?$/u)),
    ],
    ([scheme, credential]) =>
      Effect.gen(function* () {
        yield* migrate;
        const principal = yield* principalWith({ authorization: `${scheme} ${credential}` });
        expect(principal).toEqual({ kind: "anonymous" });
      }),
  );

  it.effect(
    "an agent's token gives the agent for its person, and records its use at most once a minute",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        const grace = yield* signIn(address("grace"));
        const documentId = yield* addDocument(grace.workspaceId, grace.userId);
        const agent = yield* addAgent(grace.userId, grace.workspaceId, documentId);
        const before = yield* lastUsedOf(agent.id);
        const first = yield* principalWith(bearer(agent.token));
        const used = yield* lastUsedOf(agent.id);
        const second = yield* principalWith(bearer(agent.token));
        const after = yield* lastUsedOf(agent.id);
        expect([first, second]).toEqual(
          Array.replicate({ agentId: agent.id, for: grace.userId, kind: "agent" }, 2),
        );
        expect([Option.isNone(before), Option.isSome(used)]).toEqual([true, true]);
        expect(after).toEqual(used);
        // Once the last use is more than a minute old, the next request records it again.
        const aged = "2026-01-01T00:00:00.000Z";
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update agents set last_used_at = ${aged} where id = ${agent.id}`;
        yield* principalWith(bearer(agent.token));
        const refreshed = yield* lastUsedOf(agent.id);
        expect([Option.isSome(refreshed), Option.contains(refreshed, aged)]).toEqual([true, false]);
      }),
  );

  it.effect.prop(
    "an agent token with the wrong secret is refused",
    [Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u))],
    ([secret]) =>
      Effect.gen(function* () {
        yield* migrate;
        const workspaceId = yield* newId.workspace;
        const documentId = yield* newId.document;
        const agent = yield* addAgent(UserId.make("u_someone"), workspaceId, documentId);
        const forged = `Bearer c${agent.id}_${secret}`;
        const answer = yield* principalWith({ authorization: forged });
        expect(answer).toEqual(refusal);
      }),
  );

  it.effect(
    "a revoked, unknown or malformed agent token is refused, with a session or without",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        const eve = yield* signIn(address("eve"));
        const workspaceId = yield* newId.workspace;
        const documentId = yield* newId.document;
        const revoked = yield* addAgent(UserId.make("u_someone"), workspaceId, documentId, {
          revoked: true,
        });
        const live = yield* addAgent(UserId.make("u_someone"), workspaceId, documentId);
        const unknownId = yield* newId.agent;
        const unknown = agentToken(unknownId, SecureRandom.randomBytesUnsafe(SECRET_BYTES));
        const malformed = Array.map(
          [
            "Bearer cagt_short",
            `Bearer ${Redacted.value(live.token)} trailing`,
            "Bearer cagt_ spaced",
          ],
          (authorization) => ({ authorization }),
        );
        const tokens = Array.appendAll([bearer(revoked.token), bearer(unknown)], malformed);
        const answers = yield* Effect.forEach(
          Array.appendAll(
            tokens,
            Array.map(tokens, (headers) => Struct.assign(headers, { cookie: eve.cookie })),
          ),
          principalWith,
        );
        expect(answers).toEqual(Array.replicate(refusal, 10));
      }),
  );
  it.effect("an agent's facts carry its person's memberships and grants and its own scope", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const guest = yield* signIn(address("guest"));
      const documentId = yield* addDocument(owner.workspaceId, owner.userId);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into document_grants values (${documentId}, ${guest.userId}, 'comment', ${owner.userId}, ${at})`;
      const agent = yield* addAgent(guest.userId, owner.workspaceId, documentId);
      const principal = yield* resolve(bearer(agent.token));
      const target = { document: documentId, thread: null, workspace: owner.workspaceId };
      const forAgent = yield* loadFacts(principal, target);
      const nobody = yield* resolve({});
      const forNobody = yield* loadFacts(nobody, target);
      expect(forAgent.facts).toEqual({
        agent: {
          revoked: false,
          scope: { actions: ["read", "comment"], documents: [documentId] },
          workspaceId: owner.workspaceId,
        },
        document: {
          id: documentId,
          memberAccess: "edit",
          visibility: "private",
          workspaceId: owner.workspaceId,
        },
        grants: { [documentId]: "comment" },
        memberships: { [guest.workspaceId]: "owner" },
        principal,
        thread: null,
        workspace: { id: owner.workspaceId, kind: "personal" },
      });
      expect([forAgent.accessEpoch, forNobody.accessEpoch]).toEqual([
        Option.some(1),
        Option.some(1),
      ]);
      expect([forNobody.facts.agent, forNobody.facts.grants, forNobody.facts.memberships]).toEqual([
        null,
        {},
        {},
      ]);
      // The guest may comment, so the agent may; it may not manage, and a read route hides that.
      const comment = yield* Effect.exit(authorize(forAgent.facts, { _tag: "document.comment" }));
      const manage = yield* Effect.flip(authorize(forAgent.facts, { _tag: "document.manage" }));
      const manageRead = yield* Effect.flip(
        authorizeRead(forAgent.facts, { _tag: "document.manage" }),
      );
      expect(Exit.isSuccess(comment)).toBe(true);
      expect([manage.code, manageRead.code, manageRead.message]).toEqual([
        "forbidden",
        "not-found",
        "No such document.",
      ]);
    }),
  );

  it.effect("a row outside its schema fails the load instead of passing through", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const documentId = yield* addDocument(owner.workspaceId, owner.userId, "owner");
      const principal = yield* resolve({ cookie: owner.cookie });
      const loaded = yield* Effect.exit(
        loadFacts(principal, { document: documentId, thread: null, workspace: null }),
      );
      const agent = yield* addAgent(owner.userId, owner.workspaceId, documentId, {
        revoked: false,
        scope: '{"actions":["delete"],"documents":[]}',
      });
      const resolved = yield* send("/principal", bearer(agent.token));
      expect([Exit.hasDies(loaded), resolved.status]).toEqual([true, 500]);
    }),
  );

  it.effect.prop(
    "on a read route every denial is the NotFound that IDs which do not exist get",
    [Facts, Action],
    ([facts, action]) =>
      Effect.gen(function* () {
        const missing = Struct.assign(facts, { document: null, thread: null, workspace: null });
        const denied = yield* Effect.option(Effect.flip(authorizeRead(facts, action)));
        expect(answerOf(denied)).toEqual(
          Option.isSome(denialOf(facts, action))
            ? answerOf(denialOf(missing, action))
            : Option.none(),
        );
      }),
  );

  it.layer(Outsider.layer)((world) => {
    world.effect("the outsider's document is there, and its owner may read it", () =>
      Effect.gen(function* () {
        const { hidden, missing, owner } = yield* Outsider;
        expect([Predicate.isNotNull(hidden.document), missing.document, missing.workspace]).toEqual(
          [true, null, null],
        );
        expect(decide(owner, { _tag: "document.read" }).allowed).toBe(true);
      }),
    );

    world.effect.prop(
      "an outsider's facts for a private document get the answers a missing one's do",
      [Action],
      ([action]) =>
        Effect.gen(function* () {
          const { hidden, missing } = yield* Outsider;
          expect(answerOf(denialOf(hidden, action))).toEqual(answerOf(denialOf(missing, action)));
        }),
    );
  });
});
