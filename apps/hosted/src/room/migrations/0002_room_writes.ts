import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/**
 * Creates `idempotency`, the stored result of each write by its `clientId`, and `events`, the
 * progress events by their `EventId` (see `spec.hosted-launch.room`). A landed migration is never
 * edited.
 */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    create table idempotency (
      client_id text primary key,
      result text not null,
      at text not null
    )
  `;
  yield* sql`
    create table events (
      id text primary key,
      seq integer not null,
      task_id text not null,
      actor text not null,
      body text not null,
      at text not null
    )
  `;
});
