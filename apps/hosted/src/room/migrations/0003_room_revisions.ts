import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table revisions (
    id text primary key, kind text not null, number integer not null, parent_id text,
    document_id text not null, author text not null, at text not null, hash text not null,
    restored_from text, body text, body_key text, bytes integer not null, unique(kind, number)
  )`;
  yield* sql`create table pending_blobs (revision text primary key, body_key text not null)`;
  yield* sql`create table current (kind text primary key, revision text not null references revisions(id))`;
});
