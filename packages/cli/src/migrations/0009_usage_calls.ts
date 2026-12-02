import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/**
 * Per-call usage, the share of a session each task owns, and the two columns that tie a session to
 * a parent (a subagent) and to a purpose (attempt, review, conflict). A call is keyed by its
 * session and its call key, so storing a session's usage twice changes nothing.
 */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    create table usage_calls (
      session_id text not null,
      call_key text not null,
      at text not null,
      model text,
      reasoning text,
      input integer, cached_input integer, output integer, reasoning_tokens integer,
      primary key (session_id, call_key)
    )
  `;
  yield* sql`
    create table allocations (
      session_id text not null,
      task_id text not null,
      share real not null,
      primary key (session_id, task_id)
    )
  `;
  yield* sql`alter table sessions add column parent_id text`;
  yield* sql`alter table sessions add column purpose text`;
});
