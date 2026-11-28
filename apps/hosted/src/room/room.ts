import { WellFormedText } from "@cairn/contract";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-do";
import { Context, Effect, Layer, ManagedRuntime, Option, Schema, String } from "effect";
import type { Scope } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";
import { DurableObject } from "cloudflare:workers";

import { Blobs } from "../blobs.ts";
import { migration as roomState } from "./migrations/0001_room_state.ts";

/** What the room needs of the Worker's bindings. Declared here so the Worker's env can name the room. */
export interface RoomEnv {
  readonly BLOBS: R2Bucket;
}

/** Why the room's storage could not answer: SQLite failed, or a row does not decode. */
export type RoomStateError = SqlError | Schema.SchemaError;

/** A `room_state` row. SQLite holds UTF-8, so text with a lone surrogate would not come back as it went in. */
const StateRow = Schema.Struct({ key: WellFormedText, value: WellFormedText });

/**
 * The room's own settings and counters, one string per key. `seq` and `min_epoch` live here (see
 * `spec.hosted-launch.room`), so they survive the instance being evicted.
 */
export class RoomState extends Context.Service<
  RoomState,
  {
    /** The value stored under `key`, if any. */
    readonly get: (key: string) => Effect.Effect<Option.Option<string>, RoomStateError>;
    /** Stores `value` under `key`, replacing what was there. */
    readonly set: (key: string, value: string) => Effect.Effect<void, RoomStateError>;
  }
>()("@cairn/hosted/RoomState") {
  /** The store on whichever `SqlClient` the environment provides, once `room_state` exists. */
  static readonly layer = Layer.effect(
    RoomState,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const select = SqlSchema.findOneOption({
        Request: WellFormedText,
        Result: StateRow,
        execute: (key) => sql`select key, value from room_state where key = ${key}`,
      });

      const upsert = SqlSchema.void({
        Request: StateRow,
        execute: (row) =>
          sql`insert into room_state ${sql.insert(row)} on conflict (key) do update set value = excluded.value`,
      });

      return RoomState.of({
        get: Effect.fn("RoomState.get")(function* (key) {
          const row = yield* select(key);
          return Option.map(row, (found) => found.value);
        }),
        set: Effect.fn("RoomState.set")(function* (key, value) {
          yield* upsert({ key, value });
        }),
      });
    }),
  );
}

/** What a call into the room can use. */
export type RoomServices = SqlClient.SqlClient | RoomState | Blobs;

/**
 * The room's migrations, by `<number>_<name>`. A migration is never edited once it lands: a change is
 * the next number. They run the first time an instance wakes, and only the ones it has not run yet.
 */
const migrations = SqliteMigrator.layer({
  loader: SqliteMigrator.fromRecord({ "0001_room_state": roomState }),
});

/**
 * The room's services, built from its storage and bindings: its SQLite as the `SqlClient`, with the
 * migrations run before anything else can use it.
 */
const services = (ctx: DurableObjectState, env: RoomEnv) =>
  Layer.mergeAll(RoomState.layer, Blobs.layer(env.BLOBS)).pipe(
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
 * One room per document, addressed by `idFromName(documentId)`. Its storage is its own SQLite, used
 * through `@effect/sql-sqlite-do`.
 *
 * The runtime calls the room's entry points outside any fiber. The room builds its services once, when
 * the instance wakes, and keeps them as a context without a `Scope`; `run` gives each call a `Scope`
 * of its own, released when the call ends.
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
}
