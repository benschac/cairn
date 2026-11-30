import { HostedEnv } from "../env.ts";
import { withRoom } from "../room/rpc.ts";
import { D1Client } from "@effect/sql-d1";
import { SectionId } from "@prddd/contract";
import { DocumentId } from "@prddd/contract/hosted";
import { locatedDocLinks } from "@prddd/core/doc-links";
import { Array, Effect, Schema } from "effect";

const Indexed = Schema.Struct({
  target: DocumentId,
  section: Schema.NullOr(SectionId),
  sourceSection: Schema.NullOr(SectionId),
});
const encodedRow = Schema.fromJsonString(Indexed);

/** Bound each JSON parameter while replacing the whole source in the revision mirror's D1 batch. */
export const linkStatements = Effect.fn("linkStatements")(function* (
  db: D1Database,
  source: DocumentId,
  markdown: string,
) {
  const rows = Array.map(locatedDocLinks(markdown), ({ link, sourceSection }) => ({
    target: link.target,
    section: link.section,
    sourceSection,
  }));
  // Valid section IDs and document IDs are ASCII, so the encoded length is also the UTF-8 size.
  const encoded = yield* Effect.forEach(rows, (row) => Schema.encodeEffect(encodedRow)(row));
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 2;
  // loop: carry the byte size of the active SQL JSON parameter from one row to the next.
  for (const row of encoded) {
    if (Array.isReadonlyArrayNonEmpty(batch) && size + row.length + 1 > 65536) {
      batches.push(batch);
      batch = [];
      size = 2;
    }
    batch.push(row);
    size += row.length + 1;
  }
  if (Array.isReadonlyArrayNonEmpty(batch)) batches.push(batch);
  const inserts = Array.map(batches, (group) =>
    db
      .prepare(`insert or ignore into document_links(source_id,target_id,target_section,source_section)
    select ?,json_extract(value,'$.target'),coalesce(json_extract(value,'$.section'),''),coalesce(json_extract(value,'$.sourceSection'),'')
    from json_each(?)`)
      .bind(source, "[" + Array.join(group, ",") + "]"),
  );
  return Array.prepend(
    inserts,
    db.prepare("delete from document_links where source_id=?").bind(source),
  );
});
const Edge = Schema.Struct({ id: DocumentId, section: Schema.NullOr(SectionId) });
export const edges = Effect.fn("documentLinkEdges")(function* (id: DocumentId, backwards: boolean) {
  const sql = yield* D1Client.D1Client;
  const query = backwards
    ? sql`select distinct source_id as id,nullif(source_section,'') as section from document_links where target_id=${id} order by id,section`
    : sql`select distinct target_id as id,nullif(target_section,'') as section from document_links where source_id=${id} order by id,section`;
  return yield* query.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Edge))),
    Effect.orDie,
  );
});

/** Route upgrades through the same serialized room mirror that accepts current saves. */
export const backfillDocumentLinks = Effect.gen(function* () {
  const { DB, ROOMS } = yield* HostedEnv;
  const pending = yield* Effect.promise(() =>
    DB.prepare(
      "select document_id as id from document_link_backfill order by attempts,document_id limit 12",
    ).all<{ id: DocumentId }>(),
  );
  yield* Effect.forEach(
    pending.results,
    ({ id }) =>
      withRoom(ROOMS.getByName(id), (c) => c.repairIndexes()).pipe(
        Effect.andThen(
          Effect.promise(() =>
            DB.prepare("delete from document_link_backfill where document_id=?").bind(id).run(),
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Deferred document link index", id, cause).pipe(
            Effect.andThen(
              Effect.promise(() =>
                DB.prepare(
                  "update document_link_backfill set attempts=attempts+1 where document_id=?",
                )
                  .bind(id)
                  .run(),
              ),
            ),
          ),
        ),
      ),
    { discard: true },
  );
});
