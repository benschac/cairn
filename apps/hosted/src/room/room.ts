import { makeDiscussion } from "./discussion.ts";
import { migration as roomDiscussion } from "./migrations/0006_room_discussion.ts";
import { makeApprovals } from "./approvals.ts";
import { migration as roomApprovals } from "./migrations/0005_room_approvals.ts";
import { makePlans } from "./plan.ts";
import { migration as roomPlans } from "./migrations/0004_room_plans.ts";
import {
  type DocumentId,
  type RevisionBody,
  RoomSnapshot,
  StaleAuthorization,
} from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { decide } from "@prddd/core/policy";
import { loadFacts } from "../facts.ts";
import { affectedPrincipal } from "../revocation-target.ts";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-do";
import {
  Array,
  Context,
  DateTime,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Schema,
  Semaphore,
  String,
} from "effect";
import type { Scope } from "effect";
import { HttpServerRequest, HttpServerRespondable, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { DurableObject } from "cloudflare:workers";

import { exportRoom, importRoom } from "./backup.ts";
import { Entry } from "@prddd/contract/hosted/archive";
import { Stream } from "effect";
import { linkStatements } from "../d1/links.ts";
import { indexBody, publicText } from "../d1/search.ts";
import { Blobs } from "../blobs.ts";
import { RoomEvents } from "./events.ts";
import { migration as roomState } from "./migrations/0001_room_state.ts";
import { migration as roomWrites } from "./migrations/0002_room_writes.ts";
import { makeRevisions } from "./revisions.ts";
import { migration as roomRevisions } from "./migrations/0003_room_revisions.ts";
import { RoomRpcs } from "./rpc.ts";
import { SOCKET_HEADER, Sockets, socketRequestOf } from "./sockets.ts";
import { RoomState } from "./store.ts";
import { RoomWrites } from "./writes.ts";

/** What the room needs of the Worker's bindings. Declared here so the Worker's env can name the room. */
export interface RoomEnv {
  readonly ROOMS: DurableObjectNamespace;
  readonly DB: D1Database;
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
  | RoomRpcHttp
  | RevisionMirror;

/**
 * The room's migrations, by `<number>_<name>`. A migration is never edited once it lands: a change is
 * the next number. They run the first time an instance wakes, and only the ones it has not run yet.
 */
const migrations = SqliteMigrator.layer({
  loader: SqliteMigrator.fromRecord({
    "0001_room_state": roomState,
    "0002_room_writes": roomWrites,
    "0003_room_revisions": roomRevisions,
    "0004_room_plans": roomPlans,
    "0005_room_approvals": roomApprovals,
    "0006_room_discussion": roomDiscussion,
  }),
});

/** A save spanning room storage and D1 arms a durable repair before it can commit. */
class RevisionMirror extends Context.Service<
  RevisionMirror,
  {
    readonly afterSave: <E>(
      epoch: number,
      save: Effect.Effect<RevisionBody, E>,
    ) => Effect.Effect<RevisionBody, E>;
    readonly repair: Effect.Effect<void>;
  }
>()("@prddd/hosted/RevisionMirror") {}

const mirrorLayer = (db: D1Database, storage: DurableObjectStorage, bucket: R2Bucket) =>
  Layer.effect(
    RevisionMirror,
    Effect.gen(function* () {
      const revisions = yield* makeRevisions;
      const writes = yield* RoomWrites;
      const lock = yield* Semaphore.make(1);
      const arm = Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* Effect.promise(() => storage.setAlarm(DateTime.toEpochMillis(now) + 60_000));
      });
      const sql = yield* SqlClient.SqlClient;
      const copyHeads = Effect.gen(function* () {
        // Uploads cannot participate in the room transaction. Keep an object only when its revision committed.
        const pending =
          yield* sql`select p.revision,p.body_key, r.id as committed from pending_blobs p left join revisions r on r.id=p.revision`.pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(
                Schema.Array(
                  Schema.Struct({
                    revision: Schema.String,
                    bodyKey: Schema.String,
                    committed: Schema.NullOr(Schema.String),
                  }),
                ),
              ),
            ),
            Effect.orDie,
          );
        yield* Effect.forEach(pending, (row) =>
          Effect.gen(function* () {
            if (row.committed === null) yield* Effect.promise(() => bucket.delete(row.bodyKey));
            yield* sql`delete from pending_blobs where revision=${row.revision}`.pipe(Effect.orDie);
          }),
        );
        const heads = yield* Effect.forEach(["prd", "spec"] as const, revisions.current).pipe(
          Effect.map(Array.getSomes),
        );
        yield* Effect.forEach(heads, (current) => {
          const column = current.kind === "prd" ? "current_prd" : "current_spec";
          return Effect.gen(function* () {
            const update = db
              .prepare(`update documents set ${column}=?,updated_at=max(updated_at,?) where id=?`)
              .bind(current.id, DateTime.formatIso(current.at), current.documentId);
            if (current.kind === "prd") {
              const body = yield* revisions.read(current.id).pipe(Effect.orDie);
              const links = yield* linkStatements(db, current.documentId, body.markdown).pipe(
                Effect.orDie,
              );
              const discoverable = yield* Effect.promise(() =>
                db
                  .prepare("select 1 from documents where id=? and visibility='public'")
                  .bind(current.documentId)
                  .first(),
              );
              yield* Effect.promise(() =>
                db.batch(
                  Array.prepend(
                    Array.appendAll(
                      discoverable === null
                        ? []
                        : indexBody(
                            db,
                            current.documentId,
                            current.id,
                            publicText(body.markdown).body,
                          ),
                      links,
                    ),
                    update,
                  ),
                ),
              );
              return;
            }
            yield* Effect.promise(() => update.run());
          });
        });
        yield* Effect.promise(() => storage.deleteAlarm());
      });
      return RevisionMirror.of({
        afterSave: (epoch, save) =>
          lock.withPermit(
            Effect.gen(function* () {
              yield* arm;
              const saved = yield* save;
              // The revision has committed, so the save answers as saved whatever the copy does: a
              // directory it could not reach is repaired by the alarm armed above.
              yield* writes
                .guarded(epoch, copyHeads)
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Directory copy left to the alarm", cause),
                  ),
                );
              return saved;
            }),
          ),
        // Rearm before attempting delivery so a persistent outage survives the platform retry window.
        repair: lock.withPermit(arm.pipe(Effect.andThen(copyHeads))),
      });
    }),
  );

/** The room's answers to the Worker's RPCs. */
const handlers = RoomRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const events = yield* RoomEvents;
    const writes = yield* RoomWrites;
    const revisions = yield* makeRevisions;
    const mirror = yield* RevisionMirror;
    const plans = yield* makePlans;
    const gates = yield* makeApprovals;
    const discussion = yield* makeDiscussion;
    const sockets = yield* Sockets;
    const d1 = yield* D1Client.D1Client;
    const snapshot = (history: boolean) =>
      Effect.all({
        threads: discussion.list(history),
        approvals: gates.list,
        seq: writes.seq,
        traceHash: plans.hash,
        heads: Effect.forEach(["prd", "spec"] as const, revisions.current),
      }).pipe(
        sql.withTransaction,
        Effect.map(({ seq, heads, traceHash, approvals, threads }): RoomSnapshot => ({
          approvals,
          revisions: Array.getSomes(heads),
          seq,
          threads,
          traceHash,
        })),
        Effect.orDie,
      );
    return RoomRpcs.of({
      refreshPublicIndex: () => mirror.repair,
      documentHeads: () =>
        Effect.all({
          revisions: Effect.forEach(["prd", "spec"] as const, revisions.current).pipe(
            Effect.map(Array.getSomes),
          ),
          traceHash: plans.hash,
        }).pipe(sql.withTransaction, Effect.orDie),
      uploadPlan: plans.upload,
      approveGate: gates.approve,
      discussionList: ({ history }) =>
        discussion.list(history).pipe(sql.withTransaction, Effect.catchTag("SqlError", Effect.die)),
      discussionThread: ({ root, history }) =>
        discussion
          .view(root, history)
          .pipe(sql.withTransaction, Effect.catchTag("SqlError", Effect.die)),
      discussionComment: ({ note, history }) => discussion.comment(note, history),
      discussionInsert: discussion.inserted,
      discussionEdit: discussion.edit,
      discussionStatus: discussion.setStatus,
      readPlan: () => plans.read,
      repairIndexes: () => mirror.repair,
      save: (input) => mirror.afterSave(input.epoch, revisions.save(input)),
      restore: (input) => mirror.afterSave(input.epoch, revisions.restore(input)),
      readRevision: ({ id }) => revisions.read(id),
      listRevisions: ({ kind }) => revisions.list(kind),
      revoked: ({ document, epoch, target }) =>
        Effect.gen(function* () {
          // A notice can arrive late or out of order, so the document as it is now decides how its
          // readers are told: a socket a visibility notice closes on a private PRD gets 4410.
          const anonymous = loadFacts(
            { kind: "anonymous" },
            { document, thread: null, workspace: null },
          ).pipe(Effect.provideService(D1Client.D1Client, d1));
          const before = target.kind === "visibility" ? yield* anonymous : undefined;
          yield* writes
            .advanceFloor(
              epoch,
              sockets.refresh(
                (principal) => affectedPrincipal(target, principal),
                (principal) =>
                  loadFacts(principal, { document, thread: null, workspace: null }).pipe(
                    Effect.map(({ facts }) => {
                      const read = decide(facts, { _tag: "document.read" });
                      return {
                        access: read.allowed ? read.access : ("none" as const),
                        publicOnly: !decide(facts, { _tag: "document.history" }).allowed,
                      };
                    }),
                    Effect.provideService(D1Client.D1Client, d1),
                  ),
                before !== undefined && before.facts.document?.visibility !== "public"
                  ? 4410
                  : 4403,
              ),
            )
            .pipe(Effect.orDie);
          if (target.kind === "visibility") {
            // Readers hear the visibility the document has now, once for each access epoch, even
            // when a later change moved the epoch past the one this notice carries.
            const { facts, accessEpoch } = yield* anonymous;
            const visibility = facts.document?.visibility;
            if (visibility === undefined || Option.isNone(accessEpoch)) return;
            const current = accessEpoch.value;
            yield* writes
              .acceptOnce(
                { clientId: `visibility:${current}`, epoch: current, result: Schema.Boolean },
                (next) =>
                  Effect.map(next, (seq) => ({
                    messages: [{ type: "visibility", visibility, seq }],
                    result: true,
                  })),
              )
              .pipe(
                Effect.catchIf(Schema.is(StaleAuthorization), () => Effect.succeed(false)),
                Effect.orDie,
              );
          }
        }),
      appendEvents: ({ epoch, events: sent }) =>
        events.append(epoch, sent).pipe(
          Effect.map((stored) => ({ stored })),
          // Storage that fails or does not decode is a defect, never an answer to the Worker.
          Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }),
        ),
      state: () => snapshot(false),
      stateWithHistory: () => snapshot(true),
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
    Layer.provideMerge(mirrorLayer(env.DB, ctx.storage, env.BLOBS)),
    // D1 also exports SqlClient, which revisions must keep bound to this room's SQLite.
    Layer.provide(
      Layer.effect(D1Client.D1Client, D1Client.D1Client).pipe(
        Layer.provide(D1Client.layer({ db: env.DB })),
      ),
    ),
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
          const { attachment, epoch } = yield* socketRequestOf(json).pipe(Effect.orDie);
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
  readonly #restore = Semaphore.makeUnsafe(1);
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

  /** Worker-only RPC. The room ID is derived from the named Durable Object by the caller. */
  backup(document: DocumentId): ReadableStream<Uint8Array> {
    const entries = exportRoom(this.ctx.storage.sql, document, this.env.BLOBS);
    const encoded = entries.pipe(
      Stream.mapEffect((entry) => Schema.encodeEffect(Schema.fromJsonString(Entry))(entry)),
      Stream.map((line) => line + "\n"),
      Stream.encodeText,
    );
    return Stream.toReadableStream(encoded);
  }

  import(document: DocumentId, run: string, digest: string): Promise<void> {
    if (!this.ctx.id.equals(this.env.ROOMS.idFromName(document)))
      return Promise.reject(new Error("Wrong destination room."));
    return Effect.runPromise(
      this.#restore.withPermits(1)(importRoom(this.ctx.storage, this.env, document, run, digest)),
    );
  }

  override alarm(): Promise<void> {
    return this.run(RevisionMirror.use((mirror) => mirror.repair));
  }

  override webSocketMessage(socket: WebSocket, frame: string | ArrayBuffer): Promise<void> {
    return this.run(Sockets.use((sockets) => sockets.received(socket, frame)));
  }

  override webSocketClose(socket: WebSocket): Promise<void> {
    return this.run(Sockets.use((sockets) => sockets.closed(socket)));
  }
}
