import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table plan_decisions(
  id text primary key, checkpoint text not null, revision text not null,
  payload text not null, created_at text not null, used_at text, claim text references operations(id), answer_hash text
 )`;
});
