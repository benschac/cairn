import { createHash } from "node:crypto";
import { Sha256Hex, WellFormedText } from "@prddd/contract";
import { DocumentId, RevisionId } from "@prddd/contract/hosted";
import { Array, Effect, Option, Predicate, Record, Schema, Stream, String } from "effect";
import { Blobs, blobKey, INLINE_LIMIT_BYTES } from "../blobs.ts";
import {
  Column,
  Entry as ArchiveEntry,
  InvalidArchive,
  Row,
  type Entry,
} from "@prddd/contract/hosted/archive";
import {
  identifier,
  included,
  roomTables,
  stageKey,
  tableNames,
  validateRow,
} from "../backup/tables.ts";

/** A delayed restore can only write the same bytes to this key. */
export const restoredBlobKey = (doc: DocumentId, rev: RevisionId, hash: Sha256Hex) =>
  `restored-revisions/${doc}/${rev}/${hash}.md`;

const cursorColumn = "__backup_cursor";
const Cursor = Schema.Struct({ [cursorColumn]: Schema.Int });

/** Local SQLite column names are preserved verbatim so restoring is independent of query-name transforms. */
export const exportRoom = (db: SqlStorage, document: DocumentId, bucket: R2Bucket) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const present = yield* Schema.decodeUnknownEffect(tableNames)(
        db.exec("select name from sqlite_master where type='table'").toArray(),
      );
      const tables = included(roomTables, present);
      return Stream.fromIterable(tables).pipe(
        Stream.flatMap((table) =>
          // Each read starts after the last rowid, so the export is linear in the room's rows.
          Stream.unfold(0, (after) =>
            Effect.gen(function* () {
              const raw = Array.head(
                db
                  .exec(
                    `select rowid as ${cursorColumn},* from ${identifier(table)} where rowid>? order by rowid limit 1`,
                    after,
                  )
                  .toArray(),
              );
              if (Option.isNone(raw)) return undefined;
              const { [cursorColumn]: next } = yield* Schema.decodeUnknownEffect(Cursor)(raw.value);
              const stored = yield* Schema.decodeUnknownEffect(Row)(raw.value);
              const row = Record.remove(stored, cursorColumn);
              if (table === "revisions") {
                if (row.document_id !== document)
                  return yield* new InvalidArchive({
                    message: "A stored revision belongs to a different document.",
                  });
                if (row.body_key !== null) {
                  const revision = yield* Schema.decodeUnknownEffect(RevisionId)(row.id);
                  const hash = yield* Schema.decodeUnknownEffect(Sha256Hex)(row.hash);
                  const key = row.body_key;
                  if (
                    key !== blobKey(document, revision) &&
                    key !== restoredBlobKey(document, revision, hash)
                  )
                    return yield* new InvalidArchive({
                      message: "Invalid stored revision location.",
                    });
                  const markdown = yield* Blobs.use((blobs) =>
                    blobs.read({ body: null, bodyKey: key, bytes: Number(row.bytes) }),
                  );
                  // A body changed or damaged in R2 would make a backup that no restore accepts.
                  if (
                    new TextEncoder().encode(markdown).byteLength !== row.bytes ||
                    createHash("sha256").update(markdown).digest("hex") !== hash
                  )
                    return yield* new InvalidArchive({
                      message: "A stored revision body does not match its hash.",
                    });
                  return [
                    {
                      type: "room",
                      document,
                      table,
                      row: Record.set(Record.set(row, "body", markdown), "body_key", null),
                    } satisfies Entry,
                    next,
                  ] as const;
                }
              }
              return [{ type: "room", document, table, row } satisfies Entry, next] as const;
            }),
          ),
        ),
      );
    }),
  ).pipe(Stream.provide(Blobs.layer(bucket)));

const RowJson = Schema.fromJsonString(Row);
/** The SHA-256 of every row of the room's backed-up tables, in table and row order. */
const fingerprint = (sql: SqlStorage, tables: ReadonlyArray<string>) => {
  const hash = createHash("sha256");
  Array.forEach(tables, (name) => {
    // loop: SQLite cursor keeps the hash independent of the room's total size.
    for (const row of sql.exec(`select * from ${identifier(name)} order by rowid`))
      hash.update(name + "\t" + Schema.encodeUnknownSync(RowJson)(row) + "\n");
  });
  return hash.digest("hex");
};

/** Restore under a private document ID before D1 makes the document readable. */
const fail = (message: string) => new InvalidArchive({ message });
export const importRoom = (
  storage: DurableObjectStorage,
  env: { DB: D1Database; BLOBS: R2Bucket },
  document: DocumentId,
  run: string,
  digest: string,
) =>
  Effect.gen(function* () {
    const sql = storage.sql;
    const present = yield* Schema.decodeUnknownEffect(tableNames)(
      sql.exec("select name from sqlite_master where type='table'").toArray(),
    );
    const tables = included(roomTables, present);
    const check = yield* Effect.promise(() =>
      env.DB.prepare(
        "select 1 from admin_restore_claim where digest=? and owner=? and not exists(select 1 from documents where id=?)",
      )
        .bind(digest, run, document)
        .first(),
    );
    if (check === null) return yield* fail("This room is not reserved for restore.");
    sql.exec(
      "create table if not exists admin_import(digest text primary key,fingerprint text not null)",
    );
    const prior = Array.head(
      sql
        .exec<{ digest: string; fingerprint: string }>(
          "select digest,fingerprint from admin_import",
        )
        .toArray(),
    );
    if (Option.isSome(prior) && prior.value.digest === digest) return undefined;
    // An earlier import may be replaced only while the room still holds exactly what it wrote.
    const occupied = Option.match(prior, {
      onNone: () =>
        Array.some(tables, (name) =>
          Array.isReadonlyArrayNonEmpty(
            sql.exec(`select 1 from ${identifier(name)} limit 1`).toArray(),
          ),
        ),
      onSome: (earlier) => fingerprint(sql, tables) !== earlier.fingerprint,
    });
    if (occupied) return yield* fail("The destination room already contains data.");
    sql.exec(
      "create table if not exists admin_import_rows(run text, seq integer, stmt text, data text, primary key(run,seq))",
    );
    let cursor = -1;
    // loop: each staged object holds a bounded batch of one room's rows.
    while (true) {
      const positions = yield* Effect.promise(() =>
        env.DB.prepare(
          "select seq from admin_restore_entries where run=? and document=? and seq>? order by seq limit 50",
        )
          .bind(run, document, cursor)
          .all<{ seq: number }>(),
      );
      if (!Array.isReadonlyArrayNonEmpty(positions.results)) break;
      yield* Effect.forEach(positions.results, ({ seq: first }) =>
        Effect.gen(function* () {
          const object = yield* Effect.promise(() => env.BLOBS.get(stageKey(run, first)));
          if (object === null) return yield* fail("Missing staged room rows.");
          const staged = yield* Effect.promise(() => object.text());
          return yield* Effect.forEach(
            String.split(staged, "\n"),
            (line, index) =>
              Effect.gen(function* () {
                const seq = first + index;
                const entry = yield* Schema.decodeEffect(Schema.fromJsonString(ArchiveEntry))(line);
                if (
                  entry.type !== "room" ||
                  entry.document !== document ||
                  !Array.contains(tables, entry.table)
                )
                  return yield* fail("Invalid room destination.");
                const columns = Array.map(
                  sql
                    .exec<{ name: string }>(`pragma table_info(${identifier(entry.table)})`)
                    .toArray(),
                  (r) => r.name,
                );
                if (!validateRow(columns, entry.row)) return yield* fail("Unknown room column.");
                let row = entry.row;
                if (entry.table === "revisions") {
                  const revision = yield* Schema.decodeUnknownEffect(RevisionId)(row.id);
                  if (
                    row.document_id !== document ||
                    row.body_key !== null ||
                    !Predicate.isString(row.body) ||
                    new TextEncoder().encode(row.body).byteLength !== row.bytes ||
                    createHash("sha256").update(row.body).digest("hex") !== row.hash
                  )
                    return yield* fail("Invalid revision body or document.");
                  const hash = yield* Schema.decodeUnknownEffect(Sha256Hex)(row.hash);
                  const markdown = yield* Schema.decodeEffect(WellFormedText)(row.body);
                  if (new TextEncoder().encode(markdown).byteLength > INLINE_LIMIT_BYTES) {
                    const key = restoredBlobKey(document, revision, hash);
                    yield* Effect.promise(() => env.BLOBS.put(key, markdown));
                    row = Record.set(Record.set(row, "body", null), "body_key", key);
                  }
                }
                const values = Array.map(columns, (name) =>
                  Option.getOrThrow(Record.get(row, name)),
                );
                const data = yield* Schema.encodeEffect(
                  Schema.fromJsonString(Schema.Array(Column)),
                )(values);
                const stmt = `insert into ${identifier(entry.table)}(${Array.join(Array.map(columns, identifier), ",")}) values (${Array.join(
                  Array.map(columns, () => "?"),
                  ",",
                )})`;
                sql.exec(
                  "insert or replace into admin_import_rows values(?,?,?,?)",
                  run,
                  seq,
                  stmt,
                  data,
                );
                return undefined;
              }),
            { discard: true },
          );
        }),
      );
      cursor = Array.lastNonEmpty(positions.results).seq;
    }
    const current = yield* Effect.promise(() =>
      env.DB.prepare(
        "update admin_restore_claim set expires=unixepoch()+600 where owner=? and digest=? and not exists(select 1 from workspaces) and not exists(select 1 from user) returning singleton",
      )
        .bind(run, digest)
        .first(),
    );
    if (current === null) return yield* fail("The restore reservation expired.");
    storage.transactionSync(() => {
      if (Option.isSome(prior)) {
        Array.forEach(Array.reverse(tables), (name) => {
          sql.exec(`delete from ${identifier(name)}`);
        });
      }
      // loop: SQLite cursor keeps the import independent of the room's total size.
      for (const item of sql.exec<{ stmt: string; data: string }>(
        "select stmt,data from admin_import_rows where run=? order by seq",
        run,
      )) {
        sql.exec(
          item.stmt,
          ...Schema.decodeSync(Schema.fromJsonString(Schema.Array(Column)))(item.data),
        );
      }
      sql.exec("delete from admin_import_rows");
      sql.exec("delete from admin_import");
      sql.exec("insert into admin_import values(?,?)", digest, fingerprint(sql, tables));
    });
    return undefined;
  });
