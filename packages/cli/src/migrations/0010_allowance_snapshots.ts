import { Effect } from "effect";
import { SqlClient } from "effect/sql";

/**
 * Subscription allowance snapshots: one provider reading of one allowance, `<subscription id>:<window>`,
 * from the log of the session that reported it. A reading is keyed by its allowance, its session and
 * when it was observed, so storing a session's snapshots twice changes nothing.
 */
export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    create table allowance_snapshots (
      allowance_id text not null,
      observed_at text not null,
      used_percent real not null,
      window_minutes integer not null,
      resets_at text not null,
      session_id text not null references sessions(id),
      primary key (allowance_id, session_id, observed_at)
    )
  `;
});
