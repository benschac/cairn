import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const migration = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE operations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    outcome TEXT CHECK (outcome IN ('ok','failed','interrupted')),
    changed TEXT NOT NULL DEFAULT '[]',
    owner_pid INTEGER NOT NULL,
    owner_birth TEXT,
    owner_origin TEXT,
    reporter TEXT REFERENCES operations(id),
    reported INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`CREATE TABLE operation_stages (
    operation_id TEXT NOT NULL REFERENCES operations(id),
    path TEXT NOT NULL,
    stage_id TEXT NOT NULL PRIMARY KEY
  )`;
  yield* sql`CREATE TABLE operation_replacements (
    operation_id TEXT NOT NULL REFERENCES operations(id),
    path TEXT NOT NULL,
    device TEXT NOT NULL,
    inode TEXT NOT NULL,
    PRIMARY KEY (operation_id, path, device, inode)
  )`;
});
