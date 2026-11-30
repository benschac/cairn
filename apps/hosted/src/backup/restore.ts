import { createHash, randomUUID } from "node:crypto";
import { DocumentId } from "@prddd/contract/hosted";
import { Array, Effect, Predicate, Schema, Stream } from "effect";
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

export const restore = <E>(env: typeof HostedEnv.Service, input: Stream.Stream<Uint8Array, E>) =>
  Effect.gen(function* () {
    const db = env.DB;
    const occupied = () =>
      stored(() => db.prepare("select 1 from workspaces limit 1").first<number>());
    if ((yield* occupied()) !== null) return yield* new Occupied({});
    const run = randomUUID();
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
    const staged = () =>
      db.prepare(
        "select seq from admin_restore_entries where run=? and document is not null and seq>? order by seq limit 100",
      );
    const clean = Effect.gen(function* () {
      yield* stored(() =>
        db.prepare("delete from admin_restore_claim where owner=?").bind(run).run(),
      );
      let cursor = -1;
      // loop: erase bounded batches of staged revision bodies after success or rejection.
      while (true) {
        const { results } = yield* stored(() => staged().bind(run, cursor).all<{ seq: number }>());
        if (!Array.isReadonlyArrayNonEmpty(results)) break;
        yield* stored(() => env.BLOBS.delete(Array.map(results, (r) => stageKey(run, r.seq))));
        cursor = Array.lastNonEmpty(results).seq;
      }
      yield* stored(() =>
        db.prepare("delete from admin_restore_entries where run=?").bind(run).run(),
      );
    });
    return yield* Effect.gen(function* () {
      const counts = yield* readArchive(
        input.pipe(
          Stream.tap((chunk) =>
            Effect.sync(() => {
              digest.update(chunk);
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
              yield* stored(() =>
                db
                  .prepare(
                    "insert into admin_restore_entries values (?,?,null,?,json_extract(?, '$.row'))",
                  )
                  .bind(run, position, entry.table, encoded)
                  .run(),
              );
            } else {
              if (!Array.some(roomTables, (name) => name === entry.table))
                return yield* invalid("Unknown room table.");
              yield* stored(() =>
                db
                  .prepare("insert into admin_restore_entries values (?,?,?,?,null)")
                  .bind(run, position, entry.document, entry.table)
                  .run(),
              );
              yield* stored(() => env.BLOBS.put(stageKey(run, position), encoded));
            }
            return undefined;
          }),
      );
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
          "insert into admin_restore_claim(singleton,digest,owner,expires,fresh) values(1,?,?,unixepoch()+600,not exists(select 1 from workspaces)) on conflict(singleton) do update set owner=excluded.owner,digest=excluded.digest,expires=excluded.expires,fresh=(admin_restore_claim.expires<=unixepoch() and not exists(select 1 from workspaces))",
        )
        .bind(sha, run);
      yield* Effect.tryPromise({ try: () => claim.run(), catch: () => new Occupied({}) });
      let cursor = "";
      // loop: each room reads its independently staged records from private storage.
      while (true) {
        const next = yield* stored(() =>
          db
            .prepare(
              "select document from admin_restore_entries where run=? and document>? order by document limit 1",
            )
            .bind(run, cursor)
            .first<string>("document"),
        );
        if (!Predicate.isString(next)) break;
        const doc = yield* Schema.decodeEffect(DocumentId)(next);
        yield* stored(() => env.ROOMS.getByName(doc).import(doc, run, sha));
        cursor = next;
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
                "insert into admin_restore_claim(singleton,digest,owner,expires,fresh,publishing) values(1,?,?,0,(exists(select 1 from admin_restore_claim where owner=? and digest=?) and not exists(select 1 from workspaces)),1) on conflict(singleton) do update set publishing=1,fresh=(admin_restore_claim.owner=excluded.owner and not exists(select 1 from workspaces))",
              )
              .bind(sha, run, run, sha),
          ),
        ),
      );
      return counts;
    }).pipe(Effect.ensuring(clean.pipe(Effect.ignore)));
  });
