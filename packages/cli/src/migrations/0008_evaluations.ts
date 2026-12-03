import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/**
 * One row per request of `prd judge --compare` (`spec.judging.comparing-decision-providers`): what
 * was asked of which provider, what it answered, the manifest's assignment beside it, and what the
 * request took. `answers` is the typed judgments as JSON. `disagrees` is none until both providers
 * have answered the target, then 1 when the manifest and the two providers do not all assign the
 * same model and reasoning. `cost_source` says whether `cost_usd` is a provider's report or prddd's
 * estimate.
 */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table evaluations(
    id integer primary key autoincrement,
    run_id text not null,
    at text not null,
    provider text not null check (provider in ('typesafe', 'openai')),
    model text not null,
    target text not null,
    input_hash text not null,
    input text not null,
    answers text not null,
    assignment text not null,
    manifest_assignment text not null,
    disagrees integer check (disagrees in (0, 1)),
    latency_ms integer not null,
    input_tokens integer,
    output_tokens integer,
    cost_usd real not null,
    cost_source text not null check (cost_source in ('estimate', 'reported'))
  )`;
  yield* sql`create index evaluations_run on evaluations(run_id)`;
});
