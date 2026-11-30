import { Array, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { migration as usageReports } from "./0004_usage_reports.ts";

export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Earlier decision previews occupied slots 4 and 5 before the usage report stack joined them.
  const preview =
    yield* sql`select 1 from effect_sql_migrations where migration_id=5 and name='plan_decisions'`;
  if (Array.isReadonlyArrayNonEmpty(preview)) {
    yield* usageReports;
    yield* sql`update effect_sql_migrations set name='usage_reports' where migration_id=4`;
    yield* sql`update effect_sql_migrations set name='operations' where migration_id=5`;
    return;
  }
  yield* sql`create table plan_decisions(
  id text primary key, checkpoint text not null, revision text not null,
  payload text not null, created_at text not null, used_at text, claim text references operations(id), answer_hash text
 )`;
});
