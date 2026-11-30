import {
  Access,
  AgentId,
  DocumentId,
  HostedApi,
  InvalidInput,
  StaleAuthorization,
  UserId,
  type Author,
  type Principal,
} from "@prddd/contract/hosted";
import { decide } from "@prddd/core/policy";
import { D1Client } from "@effect/sql-d1";
import { Context, DateTime, Effect, Match, Option, Schema, String } from "effect";
import { Headers, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlSchema } from "effect/sql";

import { HostedEnv } from "../env.ts";
import { authorizeRead, loadFacts } from "../facts.ts";
import { Principals } from "../principal.ts";
import { SOCKET_HEADER, socketHeaderOf, socketNameOf } from "../room/sockets.ts";

// `GET /api/documents/:id/live` (spec.hosted-launch.room, "Live updates"): the Worker decides
// `document.read` on fresh facts, then asks the document's room for a socket that carries who opened
// it, their access and when their session ends.

/** The URL of the Worker's socket request to a room. Its host is never looked up. */
const ROOM_SOCKET_URL = "https://room/live";

const isAccess = Schema.is(Access);

const NameRow = Schema.Struct({ name: Schema.String });

/**
 * The name shown for `principal`: a person's, "<agent> for <person>", or none for anonymous, cut
 * to what a socket keeps.
 */
export const authorOf = Effect.fn("authorOf")(function* (principal: Principal) {
  const sql = yield* D1Client.D1Client;
  const agentName = SqlSchema.findOne({
    Request: AgentId,
    Result: NameRow,
    execute: (id) => sql`
      select a.name || ' for ' || u.name as name
      from agents a join "user" u on u.id = a.for_user where a.id = ${id}`,
  });
  const personName = SqlSchema.findOne({
    Request: UserId,
    Result: NameRow,
    execute: (id) => sql`select name from "user" where id = ${id}`,
  });
  const { name } = yield* Match.value(principal).pipe(
    Match.discriminatorsExhaustive("kind")({
      agent: ({ agentId }) => agentName(agentId),
      anonymous: () => Effect.succeed({ name: "" }),
      user: ({ userId }) => personName(userId),
    }),
    // The principal was just resolved from these rows, so a missing one is a defect.
    Effect.orDie,
  );
  return { name, principal } satisfies Author;
});

const isStale = Schema.is(StaleAuthorization);

/** The room's answer when it refuses a socket request: the refusal, which is never a socket. */
const decodeRefusal = Schema.decodeUnknownEffect(Schema.fromJsonString(StaleAuthorization));

/**
 * Decides `document.read` for `principal` on facts loaded now and asks the room for a socket. The
 * room answers with the socket, or with `StaleAuthorization` when the document's epoch it was
 * decided under is below the room's `min_epoch`.
 */
const opened = Effect.fn("opened")(function* (
  document: DocumentId,
  principal: Principal,
  expiresAt: Option.Option<DateTime.Utc>,
) {
  const { accessEpoch, facts } = yield* loadFacts(principal, {
    document,
    thread: null,
    workspace: null,
  });
  yield* authorizeRead(facts, { _tag: "document.read" });
  // `document.read` is allowed, so the document exists and the access is at least `read`.
  const access = yield* Effect.fromOption(
    Option.liftPredicate(decide(facts, { _tag: "document.read" }).access, isAccess),
  ).pipe(Effect.orDie);
  const epoch = yield* Effect.fromOption(accessEpoch).pipe(Effect.orDie);
  const author = yield* authorOf(principal);
  const request = yield* socketHeaderOf({
    attachment: {
      access,
      author: { principal, name: socketNameOf(author.name) },
      expiresAt: Option.getOrNull(expiresAt),
      // History needs access without the public floor, which is what private messages need too.
      publicOnly: !decide(facts, { _tag: "document.history" }).allowed,
      section: null,
    },
    epoch,
  }).pipe(Effect.orDie);
  const { ROOMS } = yield* HostedEnv;
  const response = yield* Effect.promise(() =>
    ROOMS.getByName(document).fetch(ROOM_SOCKET_URL, {
      headers: { [SOCKET_HEADER]: request, upgrade: "websocket" },
    }),
  );
  return yield* Option.match(Option.fromNullOr(response.webSocket), {
    onNone: () =>
      Effect.flatMap(
        Effect.flatMap(
          Effect.promise(() => response.text()),
          (text) => decodeRefusal(text).pipe(Effect.orDie),
        ),
        Effect.fail,
      ),
    onSome: () => Effect.succeed(response),
  });
});

const notAnUpgrade = new InvalidInput({
  field: "upgrade",
  message: "This route opens a WebSocket: send `Upgrade: websocket`.",
});

export const RoomSocketLive = HttpApiBuilder.group(HostedApi, "roomSocket", (handlers) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<D1Client.D1Client | HostedEnv | Principals>();
    // The services the handler uses, without the scope this layer is built in.
    const services = Context.pick(D1Client.D1Client, HostedEnv, Principals)(context);
    return handlers.handleRaw("live", ({ params, request }) =>
      Effect.gen(function* () {
        const upgrade = Headers.get(request.headers, "upgrade");
        if (!Option.exists(upgrade, (value) => String.toLowerCase(value) === "websocket")) {
          return yield* notAnUpgrade;
        }
        const principals = yield* Principals;
        const { expiresAt, principal } = yield* principals.session;
        // Decided again, once, on fresh facts when the room has moved past the epoch it was decided
        // under. Stale a second time, the refusal is the answer, and the client tries again later.
        const response = yield* opened(params.id, principal, expiresAt).pipe(
          Effect.retry({ times: 1, while: isStale }),
        );
        return HttpServerResponse.raw(response);
      }).pipe(Effect.provideContext(services)),
    );
  }),
);
