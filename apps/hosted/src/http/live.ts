import {
  Access,
  AgentId,
  HostedApi,
  InvalidInput,
  UserId,
  type Author,
  type Principal,
} from "@prddd/contract/hosted";
import { decide } from "@prddd/core/policy";
import { D1Client } from "@effect/sql-d1";
import { Context, Effect, Match, Option, Schema, String } from "effect";
import { Headers, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { SqlSchema } from "effect/sql";

import { HostedEnv } from "../env.ts";
import { authorizeRead, loadFacts } from "../facts.ts";
import { Principals } from "../principal.ts";
import { SOCKET_HEADER, SocketAttachmentJson } from "../room/sockets.ts";

// `GET /api/documents/:id/live` (spec.hosted-launch.room, "Live updates"): the Worker decides
// `document.read` on fresh facts, then asks the document's room for a socket that carries who opened
// it, their access and when their session ends.

/** The URL of the Worker's socket request to a room. Its host is never looked up. */
const ROOM_SOCKET_URL = "https://room/live";

const isAccess = Schema.is(Access);

const NameRow = Schema.Struct({ name: Schema.String });

/** The name shown for `principal`: a person's, "<agent> for <person>", or none for anonymous. */
const authorOf = Effect.fn("authorOf")(function* (principal: Principal) {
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
        const { facts } = yield* loadFacts(principal, {
          document: params.id,
          thread: null,
          workspace: null,
        });
        yield* authorizeRead(facts, { _tag: "document.read" });
        // `document.read` is allowed, so the access is at least `read`.
        const access = yield* Effect.fromOption(
          Option.liftPredicate(decide(facts, { _tag: "document.read" }).access, isAccess),
        ).pipe(Effect.orDie);
        const author = yield* authorOf(principal);
        const attachment = yield* Schema.encodeEffect(SocketAttachmentJson)({
          access,
          author,
          expiresAt: Option.getOrNull(expiresAt),
          section: null,
        }).pipe(Effect.orDie);
        const { ROOMS } = yield* HostedEnv;
        const room = ROOMS.getByName(params.id);
        const response = yield* Effect.promise(() =>
          room.fetch(ROOM_SOCKET_URL, {
            headers: { [SOCKET_HEADER]: attachment, upgrade: "websocket" },
          }),
        );
        return HttpServerResponse.raw(response);
      }).pipe(Effect.provideContext(services)),
    );
  }),
);
