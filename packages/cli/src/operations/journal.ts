import type { PlatformError } from "effect/PlatformError";
import { Array, Effect, FileSystem, Option, Path, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { isAbandoned, ownerBirth, runtimeOrigin } from "./owner.ts";
import { cleanStage } from "./stages.ts";

const pathsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodePaths = Schema.decodeUnknownEffect(pathsJson);
const encodePaths = Schema.encodeEffect(pathsJson);

interface Replacement {
  readonly operationId: string;
  readonly path: string;
  readonly device: string;
  readonly inode: string;
}

export const startOperation = Effect.fn("operations.start")(function* (
  id: string,
  name: string,
  started: string,
  files: ReadonlyArray<string> = [],
) {
  const sql = yield* SqlClient.SqlClient;
  const birth = yield* ownerBirth;
  const changed = yield* encodePaths(files).pipe(Effect.orDie);
  yield* sql`INSERT INTO operations (id,name,started_at,owner_pid,owner_birth,owner_origin,changed)
    VALUES (${id},${name},${started},${process.pid},${birth},${runtimeOrigin},${changed}) ON CONFLICT(id) DO NOTHING`;
});

export const makeJournal = Effect.fn("operations.journal")(function* (
  id: string,
  name: string,
  started: string,
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  yield* startOperation(id, name, started);

  const record = (operation: string, file: string) =>
    sql`UPDATE operations SET changed=json_insert(changed,'$[#]',${file}) WHERE id=${operation}
      AND NOT EXISTS (SELECT 1 FROM json_each(changed) WHERE value=${file})`;

  // While holding the database write lock, inspect the target inode before another rename can replace it.
  const recover = Effect.fnUntraced(function* (entries: ReadonlyArray<Replacement>) {
    let recovered = false;
    yield* Effect.forEach(
      entries,
      (entry) =>
        Effect.gen(function* () {
          const target = path.resolveWithin(root, entry.path);
          if (Option.isNone(target)) return;
          const info = yield* fs.lstat(target.value).pipe(
            Effect.asSome,
            Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
          );
          if (
            Option.exists(
              info,
              (stat) =>
                stat.dev.toString() === entry.device &&
                Option.exists(stat.ino, (ino) => ino.toString() === entry.inode),
            )
          ) {
            recovered = true;
            yield* record(entry.operationId, entry.path);
            yield* sql`DELETE FROM operation_replacements WHERE operation_id=${entry.operationId} AND path=${entry.path} AND device=${entry.device} AND inode=${entry.inode}`;
          }
        }),
      { discard: true },
    );
    return recovered;
  });

  return {
    sql,
    reserve: (file: string, stageId: string) =>
      sql`INSERT INTO operation_stages(operation_id,path,stage_id)
        VALUES (${id},${file},${stageId})`.pipe(Effect.asVoid, Effect.orDie),
    staged: (file: string, device: string, inode: string) =>
      sql`INSERT INTO operation_replacements(operation_id,path,device,inode)
        VALUES (${id},${file},${device},${inode})`.pipe(Effect.asVoid, Effect.orDie),
    publish: (
      file: string,
      device: string,
      inode: string,
      rename: Effect.Effect<void, PlatformError>,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const entries =
              yield* sql<Replacement>`SELECT * FROM operation_replacements WHERE path=${file} AND NOT (operation_id=${id} AND device=${device} AND inode=${inode})`;
            // Commit evidence of older renames before replacing their inode. The next
            // transaction rechecks under the write lock in case another writer published.
            if (yield* recover(entries)) return false;
            yield* rename;
            yield* record(id, file);
            yield* sql`DELETE FROM operation_replacements WHERE operation_id=${id} AND path=${file} AND device=${device} AND inode=${inode}`;
            return true;
          }),
        )
        .pipe(
          Effect.repeat({ until: (published) => published }),
          Effect.asVoid,
          Effect.catchTag("SqlError", Effect.die),
        ),
    finish: (
      outcome: "ok" | "failed" | "interrupted",
      changed: ReadonlyArray<string>,
      reportedWarnings = false,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const paths = yield* encodePaths(changed);
            yield* sql`UPDATE operations SET changed=${paths},ended_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),outcome=${outcome} WHERE id=${id}`;
            yield* sql`DELETE FROM operation_stages WHERE operation_id=${id}`;
            yield* sql`DELETE FROM operation_replacements WHERE operation_id=${id}`;
            yield* sql`UPDATE operations SET reported=${outcome === "ok" || reportedWarnings ? 1 : 0},reporter=NULL WHERE reporter=${id}`;
          }),
        )
        .pipe(Effect.orDie),
    /** Records as published what a stopped operation renamed into place but never committed. */
    reconcile: (operation: string) =>
      sql
        .withTransaction(
          Effect.flatMap(
            sql<Replacement>`SELECT * FROM operation_replacements WHERE operation_id=${operation}`,
            recover,
          ),
        )
        .pipe(Effect.asVoid, Effect.orDie),
    warnings: sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{
            id: string;
            name: string;
            outcome: string | null;
            ownerPid: number;
            ownerBirth: string | null;
            ownerOrigin: string | null;
            reporterBirth: string | null;
            reporterOrigin: string | null;
            reporterPid: number | null;
            reporter: string | null;
          }>`
        SELECT o.id,o.name,o.outcome,o.owner_pid,o.owner_birth,o.owner_origin,o.reporter,
          r.owner_pid AS reporter_pid,r.owner_birth AS reporter_birth,r.owner_origin AS reporter_origin
        FROM operations o LEFT JOIN operations r ON r.id=o.reporter
        WHERE o.reported=0 AND (o.outcome='interrupted' OR o.outcome IS NULL) AND o.id!=${id} ORDER BY o.started_at,o.id`;
          const warnings = yield* Effect.forEach(rows, (row) =>
            Effect.gen(function* () {
              if (
                row.outcome === null &&
                !(yield* isAbandoned(row.ownerPid, row.ownerBirth, row.ownerOrigin))
              )
                return Option.none<string>();
              if (
                row.reporter !== id &&
                row.reporterPid !== null &&
                !(yield* isAbandoned(row.reporterPid, row.reporterBirth, row.reporterOrigin))
              )
                return Option.none<string>();
              const entries =
                yield* sql<Replacement>`SELECT * FROM operation_replacements WHERE operation_id=${row.id}`;
              yield* recover(entries);
              const stages = yield* sql<{
                path: string;
                stageId: string;
              }>`SELECT path,stage_id FROM operation_stages WHERE operation_id=${row.id}`;
              yield* Effect.forEach(stages, (stage) => cleanStage(root, stage), {
                discard: true,
              }).pipe(
                Effect.provideService(FileSystem.FileSystem, fs),
                Effect.provideService(Path.Path, path),
              );
              yield* sql`DELETE FROM operation_stages WHERE operation_id=${row.id}`;
              const [updated] = yield* sql<{
                changed: string;
              }>`UPDATE operations SET reporter=${id},outcome='interrupted',ended_at=COALESCE(ended_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id=${row.id} RETURNING changed`;
              const changed = yield* decodePaths(updated?.changed);
              yield* sql`DELETE FROM operation_replacements WHERE operation_id=${row.id}`;
              return Option.some(
                `${row.name} was interrupted. Changed files: ${Array.isReadonlyArrayEmpty(changed) ? "none" : Array.join(changed, ", ")}.`,
              );
            }),
          );
          return Array.getSomes(warnings);
        }),
      )
      .pipe(Effect.orDie),
  };
});
