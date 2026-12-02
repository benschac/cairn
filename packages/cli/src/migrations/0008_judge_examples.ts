import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/**
 * Every judgment asked of the model, kept whole with its input and answers, and the labels people
 * and outcomes give to them (`spec.judging.labels.example-store`). A row is never updated.
 */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table judge_examples (id text primary key, call text not null, target text not null, question text not null,
  input_hash text not null, input text not null, answers text not null, side text not null, side_key text not null,
  wording text not null, criteria text not null, provider text not null, model text not null, verdict text not null,
  at text not null, unique (call, question))`;
  yield* sql`create table labels (id text primary key, example_id text not null, question text not null, answer text not null,
  actor text not null, at text not null, unique (example_id, question, actor))`;
});
