import { createHash, randomUUID } from "node:crypto";
import { DocumentId } from "@prddd/contract/hosted";
import { Array, Effect, Option, Schema, Stream } from "effect";
import pkg from "../../package.json" with { type: "json" };
import type { HostedEnv } from "../env.ts";
import { Entry, InvalidArchive, readArchive } from "@prddd/contract/hosted/archive";
import {
  accountSecrets,
  deploymentTables,
  identifier,
  included,
  roomTables,
  stageKey,
  validateRow,
} from "./tables.ts";

export class Occupied extends Schema.TaggedError<Occupied, { readonly brand: unique symbol }>()(
  "Occupied",
  {},
) {}
const invalid = (message: string) => new InvalidArchive({ message });
const stored = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => invalid("Restore storage rejected a record.") });
const EntryJson = Schema.fromJsonString(Entry);
/** One D1 batch of staged rows, and one staged object of a room's rows. */
const batchRows = 50;
const batchBytes = 2 * 1024 * 1024;
const chunkRows = 500;
const chunkBytes = 4 * 1024 * 1024;

type Storage = { readonly DB: D1Database; readonly BLOBS: R2Bucket };
/** Removes what a restore or an upload of archive parts staged under `run`. */
export const erase = (env: Storage, run: string) =>
  Effect.gen(function* () {
    yield* Effect.forEach(
      [`admin-restore/${run}/`, `admin-upload/${run}/`],
      (prefix) =>
        Effect.gen(function* () {
          // loop: R2 lists at most 1,000 keys at a time, and each pass deletes what it listed.
          while (true) {
            const { objects } = yield* stored(() => env.BLOBS.list({ prefix }));
            if (!Array.isReadonlyArrayNonEmpty(objects)) break;
            yield* stored(() => env.BLOBS.delete(Array.map(objects, (object) => object.key)));
          }
        }),
      { discard: true },
    );
    yield* stored(() =>
      env.DB.batch([
        env.DB.prepare("delete from admin_restore_entries where run=?").bind(run),
        env.DB.prepare("delete from admin_restore_runs where run=?").bind(run),
      ]),
    );
  });
/** Removes what runs started over a day ago left behind: a Worker that was stopped never ran its clean-up. */
export const sweepRestores = (env: Storage) =>
  stored(() =>
    env.DB.prepare(
      "select run from admin_restore_runs where started<unixepoch()-86400 order by started limit 10",
    ).all<{ run: string }>(),
  ).pipe(
    Effect.flatMap(({ results }) =>
      Effect.forEach(results, ({ run }) => erase(env, run), { discard: true }),
    ),
  );

export const restore = <E>(env: typeof HostedEnv.Service, input: Stream.Stream<Uint8Array, E>) =>
  Effect.gen(function* () {
    const db = env.DB;
    yield* sweepRestores(env);
    const occupied = () =>
      stored(() =>
        db.prepare("select 1 from workspaces union all select 1 from user limit 1").first<number>(),
      );
    if ((yield* occupied()) !== null) return yield* new Occupied({});
    const run = randomUUID();
    yield* stored(() =>
      db.prepare("insert into admin_restore_runs values(?,unixepoch())").bind(run).run(),
    );
    const digest = createHash("sha256");
    const present = yield* stored(() =>
      db.prepare("select name from sqlite_master where type='table'").all<{ name: string }>(),
    );
    const tables = included(deploymentTables, present.results);
    const columns = yield* Effect.forEach(tables, (table) =>
      stored(() =>
        db.prepare(`pragma table_info(${identifier(table)})`).all<{ name: string }>(),
      ).pipe(Effect.map(({ results }) => [table, Array.map(results, (c) => c.name)] as const)),
    );
    let seq = 0;
    const clean = Effect.gen(function* () {
      yield* stored(() =>
        db.prepare("delete from admin_restore_claim where owner=?").bind(run).run(),
      );
      yield* erase(env, run);
    });
    // Rows are staged in batches, so a restore makes a few storage calls per thousand rows, not one per row.
    let statements: ReadonlyArray<D1PreparedStatement> = [];
    let statementBytes = 0;
    let chunk = Option.none<{
      readonly document: string;
      readonly first: number;
      readonly lines: ReadonlyArray<string>;
      readonly bytes: number;
    }>();
    const flushRows = Effect.suspend(() => {
      const batch = statements;
      statements = [];
      statementBytes = 0;
      return Array.isReadonlyArrayNonEmpty(batch)
        ? stored(() => db.batch(Array.fromIterable(batch))).pipe(Effect.asVoid)
        : Effect.void;
    });
    // The index row is written before the object, so the clean-up always finds what was put.
    const flushChunk = Effect.suspend(() =>
      Option.match(chunk, {
        onNone: () => Effect.void,
        onSome: ({ document, first, lines }) => {
          chunk = Option.none();
          statements = Array.append(
            statements,
            db
              .prepare("insert into admin_restore_entries values (?,?,?,'room',null)")
              .bind(run, first, document),
          );
          return flushRows.pipe(
            Effect.andThen(
              stored(() => env.BLOBS.put(stageKey(run, first), Array.join(lines, "\n"))).pipe(
                Effect.asVoid,
              ),
            ),
          );
        },
      }),
    );
    return yield* Effect.gen(function* () {
      const counts = yield* readArchive(
        input.pipe(
          Stream.tap((bytes) =>
            Effect.sync(() => {
              digest.update(bytes);
            }),
          ),
        ),
        (entry) =>
          Effect.gen(function* () {
            const position = seq++;
            const encoded = yield* Schema.encodeEffect(EntryJson)(entry);
            if (entry.type === "d1") {
              if (
                !Array.some(
                  columns,
                  ([name, fields]) => name === entry.table && validateRow(fields, entry.row),
                )
              )
                return yield* invalid("Unknown D1 table or column.");
              if (
                entry.table === "account" &&
                Array.some(accountSecrets, (name) => entry.row[name] !== null)
              )
                return yield* invalid("An account includes a transient credential.");
              statements = Array.append(
                statements,
                db
                  .prepare(
                    "insert into admin_restore_entries values (?,?,null,?,json_extract(?, '$.row'))",
                  )
                  .bind(run, position, entry.table, encoded),
              );
              statementBytes += encoded.length;
              if (statements.length >= batchRows || statementBytes >= batchBytes) yield* flushRows;
            } else {
              if (!Array.some(roomTables, (name) => name === entry.table))
                return yield* invalid("Unknown room table.");
              const document = entry.document;
              if (
                Option.exists(
                  chunk,
                  (open) =>
                    open.document !== document ||
                    open.lines.length >= chunkRows ||
                    open.bytes + encoded.length > chunkBytes,
                )
              )
                yield* flushChunk;
              chunk = Option.some(
                Option.match(chunk, {
                  onNone: () => ({
                    document,
                    first: position,
                    lines: [encoded],
                    bytes: encoded.length,
                  }),
                  onSome: (open) => ({
                    document,
                    first: open.first,
                    lines: Array.append(open.lines, encoded),
                    bytes: open.bytes + encoded.length,
                  }),
                }),
              );
            }
            return undefined;
          }),
        pkg.version,
      );
      yield* flushChunk;
      yield* flushRows;
      const unbound = yield* stored(() =>
        db
          .prepare(
            "select 1 from admin_restore_entries r where run=? and document is not null and not exists (select 1 from admin_restore_entries d where d.run=r.run and d.tbl='documents' and d.document is null and json_extract(d.data,'$.id')=r.document) limit 1",
          )
          .bind(run)
          .first(),
      );
      if (unbound !== null) return yield* invalid("A room has no document in the archive.");
      const sha = digest.digest("hex");
      const claim = db
        .prepare(
          "insert into admin_restore_claim(singleton,digest,owner,expires,fresh) values(1,?,?,unixepoch()+600,not exists(select 1 from workspaces) and not exists(select 1 from user)) on conflict(singleton) do update set owner=excluded.owner,digest=excluded.digest,expires=excluded.expires,fresh=(admin_restore_claim.expires<=unixepoch() and not exists(select 1 from workspaces) and not exists(select 1 from user))",
        )
        .bind(sha, run);
      yield* Effect.tryPromise({ try: () => claim.run(), catch: () => new Occupied({}) });
      let cursor = "";
      // loop: each room reads its independently staged records from private storage.
      while (true) {
        const { results } = yield* stored(() =>
          db
            .prepare(
              "select distinct document from admin_restore_entries where run=? and document>? order by document limit 100",
            )
            .bind(run, cursor)
            .all<{ document: string }>(),
        );
        if (!Array.isReadonlyArrayNonEmpty(results)) break;
        yield* Effect.forEach(results, ({ document }) =>
          Schema.decodeEffect(DocumentId)(document).pipe(
            Effect.flatMap((doc) => stored(() => env.ROOMS.getByName(doc).import(doc, run, sha))),
          ),
        );
        cursor = Array.lastNonEmpty(results).document;
      }
      const inserts = Array.map(columns, ([name, fields]) => {
        const names = Array.join(Array.map(fields, identifier), ",");
        const values = Array.join(
          Array.map(fields, (c) => `json_extract(data,'$."${c}"')`),
          ",",
        );
        return db
          .prepare(
            `insert into ${identifier(name)} (${names}) select ${values} from admin_restore_entries where run=? and document is null and tbl=? order by seq`,
          )
          .bind(run, name);
      });
      yield* stored(() =>
        db.batch(
          Array.prepend(
            Array.append(
              inserts,
              db
                .prepare("delete from admin_restore_claim where singleton=1 and digest=?")
                .bind(sha),
            ),
            db
              .prepare(
                "insert into admin_restore_claim(singleton,digest,owner,expires,fresh,publishing) values(1,?,?,0,(exists(select 1 from admin_restore_claim where owner=? and digest=?) and not exists(select 1 from workspaces) and not exists(select 1 from user)),1) on conflict(singleton) do update set publishing=1,fresh=(admin_restore_claim.owner=excluded.owner and not exists(select 1 from workspaces) and not exists(select 1 from user))",
              )
              .bind(sha, run, run, sha),
          ),
        ),
      );
      return counts;
    }).pipe(Effect.ensuring(clean.pipe(Effect.ignore)));
  });
