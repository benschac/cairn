import { WellFormedText } from "@prddd/contract";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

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
>()("@prddd/hosted/RoomState") {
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
