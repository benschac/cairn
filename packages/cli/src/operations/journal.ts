import type { PlatformError } from "effect/PlatformError";
import { Array, Clock, Effect, FileSystem, Option, Path, Schedule, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { isAbandoned, leaseRenewal, ownerBirth, runtimeOrigin } from "./owner.ts";
import { cleanStage } from "./stages.ts";

const pathsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodePaths = Schema.encodeEffect(pathsJson);

const Replacement = Schema.Struct({
  operationId: Schema.String,
  path: Schema.String,
  device: Schema.String,
  inode: Schema.String,
});
type Replacement = typeof Replacement.Type;
const Stage = Schema.Struct({ path: Schema.String, stageId: Schema.String });
/** An operation that may need a warning, with the owner of the operation that reported it, if any. */
const Unreported = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  outcome: Schema.NullOr(Schema.String),
  ownerPid: Schema.Int,
  ownerBirth: Schema.NullOr(Schema.String),
  ownerOrigin: Schema.NullOr(Schema.String),
  ownerRenewed: Schema.NullOr(Schema.Int),
  reporter: Schema.NullOr(Schema.String),
  reporterPid: Schema.NullOr(Schema.Int),
  reporterBirth: Schema.NullOr(Schema.String),
  reporterOrigin: Schema.NullOr(Schema.String),
  reporterRenewed: Schema.NullOr(Schema.Int),
});

export const startOperation = Effect.fn("operations.start")(function* (
  id: string,
  name: string,
  started: string,
  files: ReadonlyArray<string> = [],
) {
  const sql = yield* SqlClient.SqlClient;
  const birth = yield* ownerBirth;
  const changed = yield* encodePaths(files).pipe(Effect.orDie);
  const renewed = yield* Clock.currentTimeMillis;
  yield* sql`INSERT INTO operations (id,name,started_at,owner_pid,owner_birth,owner_origin,renewed_at,changed)
    VALUES (${id},${name},${started},${process.pid},${birth},${runtimeOrigin},${renewed},${changed}) ON CONFLICT(id) DO NOTHING`;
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

  const replacementsOf = SqlSchema.findAll({
    Request: Schema.String,
    Result: Replacement,
    execute: (operation) =>
      sql`SELECT * FROM operation_replacements WHERE operation_id=${operation}`,
  });
  const replacementsBefore = SqlSchema.findAll({
    Request: Replacement,
    Result: Replacement,
    execute: (own) =>
      sql`SELECT * FROM operation_replacements WHERE path=${own.path} AND NOT (operation_id=${own.operationId} AND device=${own.device} AND inode=${own.inode})`,
  });
  const stagesOf = SqlSchema.findAll({
    Request: Schema.String,
    Result: Stage,
    execute: (operation) =>
      sql`SELECT path,stage_id FROM operation_stages WHERE operation_id=${operation}`,
  });
  const unreported = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Unreported,
    execute: () => sql`
        SELECT o.id,o.name,o.outcome,o.owner_pid,o.owner_birth,o.owner_origin,o.renewed_at AS owner_renewed,o.reporter,
          r.owner_pid AS reporter_pid,r.owner_birth AS reporter_birth,r.owner_origin AS reporter_origin,
          r.renewed_at AS reporter_renewed
        FROM operations o LEFT JOIN operations r ON r.id=o.reporter
        WHERE o.reported=0 AND (o.outcome='interrupted' OR o.outcome IS NULL) AND o.id!=${id} ORDER BY o.started_at,o.id`,
  });
  const markInterrupted = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ changed: pathsJson }),
    execute: (operation) =>
      sql`UPDATE operations SET reporter=${id},outcome='interrupted',ended_at=COALESCE(ended_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id=${operation} RETURNING changed`,
  });

  // While holding the database write lock, inspect the target inode before another rename can replace it.
  // Succeeds with whether it recovered any entry.
  const recover = Effect.fnUntraced(function* (entries: ReadonlyArray<Replacement>) {
    const recovered = yield* Effect.forEach(entries, (entry) =>
      Effect.gen(function* () {
        const target = path.resolveWithin(root, entry.path);
        if (Option.isNone(target)) return false;
        const info = yield* fs.lstat(target.value).pipe(
          Effect.asSome,
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
        );
        const published = Option.exists(
          info,
          (stat) =>
            stat.dev.toString() === entry.device &&
            Option.exists(stat.ino, (ino) => ino.toString() === entry.inode),
        );
        if (published) {
          yield* record(entry.operationId, entry.path);
          yield* sql`DELETE FROM operation_replacements WHERE operation_id=${entry.operationId} AND path=${entry.path} AND device=${entry.device} AND inode=${entry.inode}`;
        }
        return published;
      }),
    );
    return Array.some(recovered, (published) => published);
  });

  return {
    sql,
    /**
     * Renews this operation's lease every `leaseRenewal` until interrupted, so a process that cannot
     * see this PID leaves the operation alone. A renewal that fails is logged and tried again at the next.
     */
    heartbeat: sql
      .withTransaction(
        // The transaction begins IMMEDIATE, so the clock is read once this renewal holds the write
        // lock: one that waited behind a long transaction is stamped when it is written.
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => sql`UPDATE operations SET renewed_at=${now} WHERE id=${id}`),
        ),
      )
      .pipe(
        Effect.ignore({ log: "Warn", message: "Could not renew the operation's lease." }),
        Effect.schedule(Schedule.spaced(leaseRenewal)),
        Effect.asVoid,
      ),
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
            const entries = yield* replacementsBefore({
              operationId: id,
              path: file,
              device,
              inode,
            });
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
          Effect.catchTag(["SqlError", "SchemaError"], Effect.die),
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
        .withTransaction(Effect.flatMap(replacementsOf(operation), recover))
        .pipe(Effect.asVoid, Effect.orDie),
    warnings: sql
      .withTransaction(
        Effect.gen(function* () {
          // Every lease is judged at the instant this transaction took the write lock: the scan
          // holds it while it probes PIDs and cleans drafts, and so blocks the very renewals that
          // would keep a later row's lease fresh.
          const now = yield* Clock.currentTimeMillis.pipe(Effect.map(Option.some));
          const rows = yield* unreported(undefined);
          const warnings = yield* Effect.forEach(rows, (row) =>
            Effect.gen(function* () {
              if (
                row.outcome === null &&
                !(yield* isAbandoned(
                  row.ownerPid,
                  row.ownerBirth,
                  row.ownerOrigin,
                  row.ownerRenewed,
                  now,
                ))
              )
                return Option.none<string>();
              if (
                row.reporter !== id &&
                row.reporterPid !== null &&
                !(yield* isAbandoned(
                  row.reporterPid,
                  row.reporterBirth,
                  row.reporterOrigin,
                  row.reporterRenewed,
                  now,
                ))
              )
                return Option.none<string>();
              yield* Effect.flatMap(replacementsOf(row.id), recover);
              const stages = yield* stagesOf(row.id);
              yield* Effect.forEach(stages, (stage) => cleanStage(root, stage), {
                discard: true,
              }).pipe(
                Effect.provideService(FileSystem.FileSystem, fs),
                Effect.provideService(Path.Path, path),
              );
              yield* sql`DELETE FROM operation_stages WHERE operation_id=${row.id}`;
              const { changed } = yield* markInterrupted(row.id);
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
