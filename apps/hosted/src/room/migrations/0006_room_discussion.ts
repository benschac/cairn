import { Effect } from "effect";
import { SqlClient } from "effect/sql";
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table threads (root text primary key,anchor text not null,status text not null,resolved_by text,resolved_at text,created_at text not null)`;
  yield* sql`create table comments(id text primary key,thread text not null references threads(root),author text not null,body text not null,at text not null,edited_at text,version integer not null default 1)`;
  yield* sql`create index comments_for_thread on comments(thread)`;
});
