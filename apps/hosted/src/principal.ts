import { AgentId, AgentRow, Principal, Unauthenticated } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import {
  Array,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
  String,
} from "effect";
import { Digest, Mac } from "effect/crypto";
import { Base64Url, Hex } from "effect/encoding";
import { Headers, HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlSchema } from "effect/sql";

import { Auth } from "./auth.ts";

// Who a request acts as (spec.hosted-launch.worker-and-storage, "Principal"): a Better Auth session
// cookie or device-authorization bearer token gives a person, an `Authorization: Bearer cagt_…`
// header gives an agent, and anything else is anonymous.

/** How many random bytes an agent's secret has. */
export const SECRET_BYTES = 32;

/** A bearer credential that claims to be an agent's: everything after `Bearer cagt_`. */
const AGENT_BEARER = /^bearer\s+(cagt_[\s\S]*)$/iu;

/**
 * An agent's token: `cagt_`, the twelve characters of its ID after `agt_`, `_`, and its secret,
 * 32 bytes in unpadded base64url (spec.hosted-launch.agent-credentials-and-gate-approvals).
 */
const AGENT_TOKEN = /^cagt_([a-z0-9]{12})_([A-Za-z0-9_-]{43})$/u;

/** The token an agent sends for `secret`. Only its hash is stored, and it is never logged. */
export const agentToken = (agentId: AgentId, secret: Uint8Array): Redacted.Redacted =>
  Redacted.make(`c${agentId}_${Base64Url.encode(secret)}`);

/** The hash `agents.token_hash` keeps for an agent's secret. */
export const secretHashOf = Effect.fn("secretHashOf")(function* (secret: Uint8Array) {
  const digest = yield* Digest.Digest;
  const hex = yield* digest.digestHex(Digest.sha256, secret);
  return yield* Schema.decodeEffect(AgentRow.fields.secretHash)(hex).pipe(Effect.orDie);
});

/** The refusal a revoked or unknown agent token gets, the same for both. */
const refused = new Unauthenticated({
  message: "This agent's credential was revoked or is unknown.",
});

/** An agent's row, read through the contract's `AgentRow` from one JSON object D1 builds. */
const AgentLookup = Schema.Struct({ agent: Schema.fromJsonString(AgentRow) });

/** How long `last_used_at` may lag: it is written at most once a minute. */
const USE_RESOLUTION = Duration.minutes(1);

const AgentUse = Schema.Struct({
  at: Schema.DateTimeUtcFromString,
  id: AgentId,
  since: Schema.DateTimeUtcFromString,
});

const anonymous: Principal = { kind: "anonymous" };

/**
 * Resolves the current request to its `Principal`. A revoked or unknown agent token is
 * `Unauthenticated`; every other request has a principal, anonymous when it carries no session.
 *
 * @effect-expect-leaking HttpServerRequest
 */
export class Principals extends Context.Service<
  Principals,
  {
    /**
     * The request's principal. A person's response carries the cookies Better Auth set while reading
     * the session, as `Authentication` does, so a refreshed session reaches the browser.
     */
    readonly current: Effect.Effect<
      Principal,
      Unauthenticated,
      HttpServerRequest.HttpServerRequest
    >;
    /** `current`, and when a person's session ends; none for an agent or anonymous request. */
    readonly session: Effect.Effect<
      { readonly expiresAt: Option.Option<DateTime.Utc>; readonly principal: Principal },
      Unauthenticated,
      HttpServerRequest.HttpServerRequest
    >;
  }
>()("@prddd/hosted/Principals") {
  static readonly layer = Layer.effect(
    Principals,
    Effect.gen(function* () {
      const auth = yield* Auth;
      const sql = yield* D1Client.D1Client;
      const digest = yield* Digest.Digest;

      const findAgent = SqlSchema.findOneOption({
        Request: AgentId,
        Result: AgentLookup,
        execute: (id) => sql`
          select json_object(
            'createdAt', created_at, 'for', for_user, 'id', id, 'lastUsedAt', last_used_at,
            'name', name, 'revokedAt', revoked_at, 'scope', json(scope), 'secretHash', token_hash,
            'workspaceId', workspace_id
          ) as agent
          from agents where id = ${id}`,
      });

      const touch = SqlSchema.void({
        Request: AgentUse,
        execute: ({ at, id, since }) => sql`
          update agents set last_used_at = ${at}
          where id = ${id} and (last_used_at is null or last_used_at < ${since})`,
      });

      /**
       * The agent a token names, when its secret's hash matches in constant time and it is not
       * revoked. The hash is computed before the lookup, so a wrong ID and a wrong secret cost alike.
       */
      const agentOf = Effect.fn("Principals.agentOf")(function* (token: Redacted.Redacted) {
        const parsed = String.match(AGENT_TOKEN)(Redacted.value(token));
        const [idPart, encoded] = yield* Effect.fromOption(
          Option.all([Option.flatMap(parsed, Array.get(1)), Option.flatMap(parsed, Array.get(2))]),
        );
        const secret = yield* Effect.fromOption(Result.getSuccess(Base64Url.decode(encoded)));
        const computed = yield* digest.digest(Digest.sha256, secret);
        const row = yield* findAgent(AgentId.make(`agt_${idPart}`));
        const agent = yield* Effect.fromOption(
          Option.filter(
            Option.map(row, (found) => found.agent),
            (each) =>
              Option.exists(Result.getSuccess(Hex.decode(each.secretHash)), (stored) =>
                Mac.timingSafeEqual(computed, stored),
              ) && Option.isNone(Option.fromNullOr(each.revokedAt)),
          ),
        );
        const now = yield* DateTime.now;
        const since = DateTime.subtractDuration(now, USE_RESOLUTION);
        // The row just read says whether a write is due; the update's own condition settles a race.
        const due = Option.match(Option.fromNullOr(agent.lastUsedAt), {
          onNone: () => true,
          onSome: (last) => DateTime.isLessThan(last, since),
        });
        if (due) yield* touch({ at: now, id: agent.id, since });
        return { agentId: agent.id, for: agent.for, kind: "agent" } satisfies Principal;
      });

      const agent = (token: Redacted.Redacted) =>
        agentOf(token).pipe(
          Effect.catchTag("NoSuchElementError", () => Effect.fail(refused)),
          // A D1 failure, or a row outside its schema, is a defect: a 500, never a principal.
          Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }),
        );

      const person = Effect.gen(function* () {
        const session = yield* auth.session;
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(HttpServerResponse.mergeCookies(response, session.cookies)),
        );
        return {
          expiresAt: session.expiresAt,
          principal: Option.match(session.user, {
            onNone: () => anonymous,
            onSome: (user): Principal => ({ kind: "user", userId: user.id }),
          }),
        };
      });

      const resolved = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const token = Option.flatMap(
          Option.flatMap(Headers.get(request.headers, "authorization"), String.match(AGENT_BEARER)),
          Array.get(1),
        );
        return yield* Option.match(token, {
          onNone: () => person,
          onSome: (raw) =>
            Effect.map(agent(Redacted.make(raw)), (principal) => ({
              expiresAt: Option.none<DateTime.Utc>(),
              principal,
            })),
        });
      });

      return Principals.of({
        current: Effect.map(resolved, ({ principal }) => principal),
        session: resolved,
      });
    }),
  ).pipe(Layer.provide(Digest.layerWebCrypto));
}

/** The current request's principal, for a handler that has `Principals`. */
export const currentPrincipal = Effect.flatMap(
  Effect.service(Principals),
  ({ current }) => current,
);
