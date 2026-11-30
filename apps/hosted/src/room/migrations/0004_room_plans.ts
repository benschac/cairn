import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table plan_records (n integer primary key autoincrement,id text not null unique,record text not null,hash text not null)`;
  yield* sql`create table plan_snapshots (hash text not null,part integer not null,body text not null,primary key(hash,part))`;
});
