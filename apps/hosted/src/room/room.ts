import { RoomSnapshot } from "@prddd/contract/hosted";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-do";
import { Context, Effect, Layer, ManagedRuntime, Option, Schema, String } from "effect";
import type { Scope } from "effect";
import { HttpServerRequest, HttpServerRespondable, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { SqlClient } from "effect/sql";
import { DurableObject } from "cloudflare:workers";

import { Blobs } from "../blobs.ts";
import { RoomEvents } from "./events.ts";
import { migration as roomState } from "./migrations/0001_room_state.ts";
import { migration as roomWrites } from "./migrations/0002_room_writes.ts";
import { RoomRpcs, StaleAuthorization } from "./rpc.ts";
import { SOCKET_HEADER, SocketRequestJson, Sockets } from "./sockets.ts";
import { RoomState } from "./store.ts";
import { RoomWrites } from "./writes.ts";

/** What the room needs of the Worker's bindings. Declared here so the Worker's env can name the room. */
export interface RoomEnv {
  readonly BLOBS: R2Bucket;
}

/** The HTTP side of the room's RPC server, which its `fetch` hands each RPC request to. */
class RoomRpcHttp extends Context.Service<
  RoomRpcHttp,
  Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    Scope.Scope | HttpServerRequest.HttpServerRequest
  >
>()("@prddd/hosted/RoomRpcHttp") {}

/** What a call into the room can use. */
export type RoomServices =
  | SqlClient.SqlClient
  | RoomState
  | Blobs
  | Sockets
  | RoomWrites
  | RoomEvents
  | RoomRpcHttp;

/**
 * The room's migrations, by `<number>_<name>`. A migration is never edited once it lands: a change is
 * the next number. They run the first time an instance wakes, and only the ones it has not run yet.
 */
const migrations = SqliteMigrator.layer({
  loader: SqliteMigrator.fromRecord({
    "0001_room_state": roomState,
    "0002_room_writes": roomWrites,
  }),
});

/** The room's answers to the Worker's RPCs. */
const handlers = RoomRpcs.toLayer(
  Effect.gen(function* () {
    const events = yield* RoomEvents;
    const writes = yield* RoomWrites;
    return RoomRpcs.of({
      appendEvents: ({ epoch, events: sent }) =>
        events.append(epoch, sent).pipe(
          Effect.map((stored) => ({ stored })),
          // Storage that fails or does not decode is a defect, never an answer to the Worker.
          Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }),
        ),
      // Revisions, threads, the trace and approvals join the room with their own tasks.
      state: () =>
        writes.seq.pipe(
          Effect.map((seq): RoomSnapshot => ({
            approvals: [],
            revisions: [],
            seq,
            threads: [],
            traceHash: null,
          })),
          Effect.orDie,
        ),
    });
  }),
);

const rpcHttp = Layer.effect(RoomRpcHttp, RpcServer.toHttpEffect(RoomRpcs)).pipe(
  Layer.provide(Layer.merge(handlers, RpcSerialization.layerJson)),
);

/**
 * The room's services, built from its storage and bindings: its SQLite as the `SqlClient`, with the
 * migrations run before anything else can use it.
 */
const services = (ctx: DurableObjectState, env: RoomEnv) =>
  rpcHttp.pipe(
    Layer.provideMerge(RoomEvents.layer),
    Layer.provideMerge(RoomWrites.layer),
    Layer.provideMerge(Layer.mergeAll(RoomState.layer, Blobs.layer(env.BLOBS), Sockets.layer(ctx))),
    Layer.provideMerge(migrations),
    Layer.provideMerge(
      SqliteClient.layer({
        storage: ctx.storage,
        transformQueryNames: String.camelToSnake,
        transformResultNames: String.snakeToCamel,
      }),
    ),
  );

/**
 * What the room's `fetch` answers: a socket for a request from the Worker that carries one's
 * attachment, unless the epoch it was decided under is stale, and an RPC for any other.
 */
const fetched = (request: Request) =>
  Effect.gen(function* () {
    const socketRequest = Option.fromNullOr(request.headers.get(SOCKET_HEADER));
    return yield* Option.match(socketRequest, {
      onNone: () =>
        RoomRpcHttp.use((http) =>
          http.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(request),
            ),
            Effect.map((response) => HttpServerResponse.toWeb(response)),
          ),
        ),
      onSome: (json) =>
        Effect.gen(function* () {
          // Only the Worker builds this header, so a request that does not decode is a defect.
          const { attachment, epoch } = yield* Schema.decodeEffect(SocketRequestJson)(json).pipe(
            Effect.orDie,
          );
          const sockets = yield* Sockets;
          const writes = yield* RoomWrites;
          return yield* writes.guarded(epoch, sockets.accept(attachment)).pipe(
            Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }),
            Effect.catchIf(Schema.is(StaleAuthorization), (stale) =>
              Effect.map(HttpServerRespondable.toResponse(stale), (response) =>
                HttpServerResponse.toWeb(response),
              ),
            ),
          );
        }),
    });
  });

/**
 * One room per document, addressed by `idFromName(documentId)`. Its storage is its own SQLite, used
 * through `@effect/sql-sqlite-do`.
 *
 * The runtime calls the room's entry points outside any fiber. The room builds its services once, when
 * the instance wakes, and keeps them as a context without a `Scope`; `run` gives each call a `Scope`
 * of its own, released when the call ends. A room woken from hibernation by a socket's message builds
 * them again before it handles that message.
 */
export class PrdRoom extends DurableObject<RoomEnv> {
  readonly #runtime: ManagedRuntime.ManagedRuntime<RoomServices, unknown>;

  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env);
    this.#runtime = ManagedRuntime.make(services(ctx, env));
    // No call is handled until the services are built, which runs the migrations.
    void ctx.blockConcurrencyWhile(() => this.#runtime.context());
  }

  /**
   * Runs `effect` with the room's services and a `Scope` of its own. An own property, not a method, so
   * the room does not offer it over Workers RPC: an `Effect` cannot cross the wire.
   */
  readonly run = <A, E>(effect: Effect.Effect<A, E, RoomServices | Scope.Scope>): Promise<A> =>
    this.#runtime.runPromise(Effect.scoped(effect));

  /** The Worker's RPCs, and the sockets it has decided to open. */
  override fetch(request: Request): Promise<Response> {
    return this.run(fetched(request));
  }

  override webSocketMessage(socket: WebSocket, frame: string | ArrayBuffer): Promise<void> {
    return this.run(Sockets.use((sockets) => sockets.received(socket, frame)));
  }

  override webSocketClose(socket: WebSocket): Promise<void> {
    return this.run(Sockets.use((sockets) => sockets.closed(socket)));
  }
}
