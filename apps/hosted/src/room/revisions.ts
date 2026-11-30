import { Sha256Hex, WellFormedText } from "@prddd/contract";
import {
  Author,
  DocumentId,
  InvalidInput,
  NotFound,
  Revision,
  RevisionId,
  StaleRevision,
  randomId,
  type RestoreInput,
  type RevisionKind,
  type SaveInput,
} from "@prddd/contract/hosted";
import { assignSectionIds } from "@prddd/core/section-ids";
import { Array, DateTime, Effect, Option, Schema, Struct } from "effect";
import { Hex } from "effect/encoding";
import { SqlClient } from "effect/sql";
import { Blobs, StoredBody, INLINE_LIMIT_BYTES, blobKey } from "../blobs.ts";
import { RoomWrites } from "./writes.ts";

export interface Writer {
  readonly author: Author;
  readonly documentId: DocumentId;
  readonly epoch: number;
}
const Row = Revision.pipe(Schema.fieldsAssign({ author: Schema.fromJsonString(Author) }));
const metadata =
  "id, document_id, kind, number, parent_id as parent, author, at, hash, restored_from, bytes";
const cap = 5 * 1024 * 1024;
const invalid = (message: string) => new InvalidInput({ message, field: "markdown" });

export const makeRevisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const writes = yield* RoomWrites;
  const blobs = yield* Blobs;
  const columns = sql.literal(metadata);
  const decode = Schema.decodeUnknownEffect(Row);
  const list = (kind: RevisionKind) =>
    sql`select ${columns} from revisions where kind=${kind} order by number desc`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Row))),
      Effect.orDie,
    );
  const current = (kind: RevisionKind) =>
    sql`select ${columns} from revisions where id=(select revision from current where kind=${kind})`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Row))),
      Effect.map(Array.head),
      Effect.orDie,
    );
  const read = Effect.fn("RoomRevisions.read")(function* (id: RevisionId) {
    const rows = yield* sql`select ${columns}, body, body_key from revisions where id=${id}`.pipe(
      Effect.orDie,
    );
    const row = yield* Array.head(rows).pipe(
      Effect.fromOption,
      Effect.mapError(() => new NotFound({ message: "Revision not found." })),
    );
    const record = yield* decode(row).pipe(Effect.orDie);
    const stored = yield* Schema.decodeUnknownEffect(StoredBody)(row).pipe(Effect.orDie);
    const markdown = yield* blobs.read(stored).pipe(Effect.orDie);
    return Struct.assign(record, { markdown });
  });
  const save = (input: SaveInput & Writer, restoredFrom: RevisionId | null) =>
    Effect.gen(function* () {
      // Cache only the immutable revision ID: a multi-megabyte body never enters the idempotency row.
      const key = yield* Schema.encodeEffect(
        Schema.fromJsonString(
          Schema.Tuple([Schema.String, Schema.String, Author.fields.principal, Schema.String]),
        ),
      )([
        "revision",
        restoredFrom === null ? "save" : "restore",
        input.author.principal,
        input.clientId,
      ]).pipe(Effect.orDie);
      const revision = RevisionId.make(randomId("rev"));
      const sourceBytes = new TextEncoder().encode(input.markdown).byteLength;
      const markdown =
        sourceBytes > cap ? input.markdown : assignSectionIds(input.markdown, input.kind).markdown;
      const bytes = new TextEncoder().encode(markdown);
      if (bytes.byteLength > INLINE_LIMIT_BYTES && bytes.byteLength <= cap)
        yield* sql`insert into pending_blobs(revision,body_key) values (${revision},${blobKey(input.documentId, revision)})`.pipe(
          Effect.orDie,
        );
      const id = yield* writes
        .acceptOnce({ clientId: key, epoch: input.epoch, result: RevisionId }, (next) =>
          Effect.gen(function* () {
            const head = yield* current(input.kind);
            const parent = Option.getOrNull(Option.map(head, (value) => value.id));
            if (input.base !== parent) {
              if (Option.isNone(head))
                return yield* new StaleRevision({
                  message: "There is no current revision of this kind.",
                  current: null,
                });
              const body = yield* read(head.value.id);
              return yield* new StaleRevision({
                message: "The document has changed.",
                current: body,
              });
            }
            if (!Schema.is(WellFormedText)(input.markdown) || sourceBytes > cap)
              return yield* invalid("Markdown must be well-formed UTF-8 and at most 5 MiB.");
            if (bytes.byteLength > cap)
              return yield* invalid("Markdown with section IDs exceeds 5 MiB.");
            const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes));
            const hash = Sha256Hex.make(Hex.encode(new Uint8Array(digest)));
            if (restoredFrom === null && Option.isSome(head) && head.value.hash === hash)
              return { messages: [], result: head.value.id };
            const stored = yield* blobs
              .store(input.documentId, revision, markdown)
              .pipe(Effect.orDie);
            const record: Revision = {
              id: revision,
              documentId: input.documentId,
              at: yield* DateTime.now,
              kind: input.kind,
              author: input.author,
              hash,
              number: Option.match(head, { onNone: () => 1, onSome: (last) => last.number + 1 }),
              parent,
              restoredFrom,
              bytes: stored.bytes,
            };
            const row = yield* Schema.encodeEffect(Row)(record).pipe(Effect.orDie);
            yield* sql`insert into revisions ${sql.insert(Struct.assign(Struct.omit(row, ["parent"]), { parentId: parent, body: stored.body, bodyKey: stored.bodyKey }))}`;
            yield* sql`insert into current(kind,revision) values (${input.kind},${revision}) on conflict(kind) do update set revision=excluded.revision`;
            const seq = yield* next;
            return {
              messages: [{ type: "revision" as const, revision: record, seq }],
              result: revision,
            };
          }),
        )
        .pipe(Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }));
      return yield* read(id);
    });
  const restore = (input: RestoreInput & Writer) =>
    Effect.gen(function* () {
      const body = yield* read(input.revision);
      return yield* save(
        Struct.assign(input, { kind: body.kind, markdown: body.markdown }),
        input.revision,
      );
    });
  return { read, list, current, save: (input: SaveInput & Writer) => save(input, null), restore };
});
