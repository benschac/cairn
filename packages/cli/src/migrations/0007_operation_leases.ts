import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/** When an operation's owner last renewed its lease, in epoch milliseconds; a row written before has none. */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE operations ADD COLUMN renewed_at INTEGER`;
});
