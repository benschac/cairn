import type { PlatformError } from "effect/PlatformError";
import { Array, Effect, FileSystem, Option, Path, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

const isAbandoned = (pid: number) =>
  Effect.try({
    try: () => process.kill(pid, 0),
    catch: (error) => Predicate.hasProperty(error, "code") && error.code === "ESRCH",
  }).pipe(Effect.match({ onSuccess: () => false, onFailure: (missing) => missing }));

const decodePaths = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

interface Replacement {
  readonly operationId: string;
  readonly path: string;
  readonly device: string;
  readonly inode: string;
}

export const makeJournal = Effect.fn("operations.journal")(function* (
  id: string,
  name: string,
  started: string,
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO operations (id,name,started_at,owner_pid) VALUES (${id},${name},${started},${process.pid})`;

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
    finish: (outcome: "ok" | "failed" | "interrupted") =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`UPDATE operations SET ended_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),outcome=${outcome} WHERE id=${id}`;
            yield* sql`DELETE FROM operation_replacements WHERE operation_id=${id}`;
            yield* sql`UPDATE operations SET reported=${outcome === "ok" ? 1 : 0},reporter=NULL WHERE reporter=${id}`;
          }),
        )
        .pipe(Effect.orDie),
    warnings: sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{
            id: string;
            name: string;
            outcome: string | null;
            ownerPid: number;
            reporterPid: number | null;
            reporter: string | null;
          }>`
        SELECT o.id,o.name,o.outcome,o.owner_pid,o.reporter,r.owner_pid AS reporter_pid
        FROM operations o LEFT JOIN operations r ON r.id=o.reporter
        WHERE o.reported=0 AND (o.outcome='interrupted' OR o.outcome IS NULL) AND o.id!=${id} ORDER BY o.started_at,o.id`;
          const warnings = yield* Effect.forEach(rows, (row) =>
            Effect.gen(function* () {
              if (row.outcome === null && !(yield* isAbandoned(row.ownerPid)))
                return Option.none<string>();
              if (
                row.reporter !== id &&
                row.reporterPid !== null &&
                !(yield* isAbandoned(row.reporterPid))
              )
                return Option.none<string>();
              const entries =
                yield* sql<Replacement>`SELECT * FROM operation_replacements WHERE operation_id=${row.id}`;
              yield* recover(entries);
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
