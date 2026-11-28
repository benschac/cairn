import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/**
 * Creates `room_state`: the room's own counters and settings, one row per key (its `seq` and
 * `min_epoch` are kept here, see `spec.hosted-launch.room`). A landed migration is never edited.
 */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    create table room_state (
      key text primary key,
      value text not null
    )
  `;
});
