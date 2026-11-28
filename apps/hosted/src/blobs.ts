import { WellFormedText } from "@cairn/contract";
import type { DocumentId, RevisionId } from "@cairn/contract/hosted";
import { Context, Effect, Layer, Predicate, Schema } from "effect";

/** A revision body of more than this many bytes lives in R2, not in the room's SQLite. */
export const INLINE_LIMIT_BYTES = 512 * 1024;

/**
 * A revision body kept in the room's own SQLite row: `body` is set and `bodyKey` is null. The three
 * fields are the `body`, `body_key` and `bytes` columns of a revision row (see
 * `spec.hosted-launch.revisions`).
 */
export const InlineBody = Schema.Struct({
  body: Schema.String,
  bodyKey: Schema.Null,
  bytes: Schema.Int,
});

/** A revision body kept in R2: `bodyKey` names the object and `body` is null. */
export const BlobBody = Schema.Struct({
  body: Schema.Null,
  bodyKey: Schema.String,
  bytes: Schema.Int,
});

/** Where a revision body is kept, and how many UTF-8 bytes it has. */
export const StoredBody = Schema.Union([InlineBody, BlobBody]);
export type StoredBody = typeof StoredBody.Type;

/** R2 failed to store or read a body. */
export class BlobFailure extends Schema.TaggedError<
  BlobFailure,
  { readonly brand: unique symbol }
>()("BlobFailure", {
  key: Schema.String,
  operation: Schema.Literals(["put", "get"]),
  detail: Schema.String,
}) {
  override get message() {
    return `R2 ${this.operation} of ${this.key} failed: ${this.detail}`;
  }
}

const isBlob = Schema.is(BlobBody);

const utf8 = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });

/** What R2 reported, for a message. */
const detailOf = (cause: unknown): string => (Predicate.isError(cause) ? cause.message : "unknown");

/** A body's row names an R2 object that is not there. */
export class BlobMissing extends Schema.TaggedError<
  BlobMissing,
  { readonly brand: unique symbol }
>()("BlobMissing", { key: Schema.String }) {
  override get message() {
    return `R2 has no object ${this.key}`;
  }
}

/** The R2 key of a revision's body. */
export const blobKey = (document: DocumentId, revision: RevisionId): string =>
  `revisions/${document}/${revision}.md`;

/**
 * Keeps revision bodies. A body of up to 512 KiB is returned to be stored inline; a larger one goes
 * to R2 at `revisions/<document>/<revision>.md`. R2 is reached only through a document's room, so the
 * room's policy applies to it: only `PrdRoom` provides this service.
 */
export class Blobs extends Context.Service<
  Blobs,
  {
    /**
     * Stores a body where its size says, and returns where it went. Text with a lone surrogate fails:
     * UTF-8 would replace it, so the body would not come back as it went in.
     */
    readonly store: (
      document: DocumentId,
      revision: RevisionId,
      markdown: string,
    ) => Effect.Effect<StoredBody, BlobFailure | Schema.SchemaError>;
    /** The body a `store` returned, unchanged. */
    readonly read: (stored: StoredBody) => Effect.Effect<string, BlobFailure | BlobMissing>;
  }
>()("@cairn/hosted/Blobs") {
  /** The service over an R2 bucket. */
  static readonly layer = (bucket: R2Bucket) =>
    Layer.succeed(
      Blobs,
      Blobs.of({
        store: Effect.fn("Blobs.store")(function* (document, revision, markdown) {
          yield* Schema.decodeEffect(WellFormedText)(markdown);
          const bytes = new TextEncoder().encode(markdown);
          if (bytes.byteLength <= INLINE_LIMIT_BYTES) {
            return { body: markdown, bodyKey: null, bytes: bytes.byteLength };
          }
          const key = blobKey(document, revision);
          yield* Effect.tryPromise({
            try: () => bucket.put(key, bytes),
            catch: (cause) => new BlobFailure({ detail: detailOf(cause), key, operation: "put" }),
          });
          return { body: null, bodyKey: key, bytes: bytes.byteLength };
        }),
        read: Effect.fn("Blobs.read")(function* (stored) {
          if (!isBlob(stored)) {
            return stored.body;
          }
          const key = stored.bodyKey;
          const object = yield* Effect.tryPromise({
            try: () => bucket.get(key),
            catch: (cause) => new BlobFailure({ detail: detailOf(cause), key, operation: "get" }),
          });
          if (Predicate.isNull(object)) {
            return yield* new BlobMissing({ key });
          }
          return yield* Effect.tryPromise({
            // `text()` drops a leading byte order mark, which is part of the markdown.
            try: () => object.arrayBuffer().then((buffer) => utf8.decode(buffer)),
            catch: (cause) => new BlobFailure({ detail: detailOf(cause), key, operation: "get" }),
          });
        }),
      }),
    );
}
