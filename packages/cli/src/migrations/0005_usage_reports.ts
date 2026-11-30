import { Array, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { migration as operations } from "./0004_operations.ts";

/** Keep the landed operations journal in slot 4, including databases from the earlier stats preview. */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const preview =
    yield* sql`select 1 from effect_sql_migrations where migration_id=4 and name='usage_reports'`;
  if (Array.isReadonlyArrayNonEmpty(preview)) {
    yield* operations;
    yield* sql`update effect_sql_migrations set name='operations' where migration_id=4`;
    return;
  }
  yield* sql`create table usage_reports(session_id text primary key references sessions(id), report text not null, stored_at text not null)`;
});
