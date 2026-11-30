import { createHash } from "node:crypto";
import { Sha256Hex } from "../judgments.ts";
import { DocumentId } from "./ids.ts";
import { DateTime, Effect, Predicate, Schema, Stream, String } from "effect";

/**
 * The backup archive: a header, one line per row and a trailer with the counts and the SHA-256 of
 * every line before it. The Worker writes and restores it; `prd admin backup` checks it before
 * keeping a download. Its own subpath, because it hashes with `node:crypto`.
 */
const Header = Schema.Struct({
  type: Schema.Literal("header"),
  formatVersion: Schema.Literal(1),
  appVersion: Schema.NonEmptyString,
  createdAt: Schema.DateTimeUtcFromString,
});
/** The most numbered parts one restore upload may have: the Worker accepts parts 0 to 999. */
export const maxArchiveParts = 1000;
export const Column = Schema.Union([Schema.String, Schema.Finite, Schema.Null]);
export const Row = Schema.Record(Schema.String, Column);
export type Row = typeof Row.Type;
const D1Row = Schema.Struct({ type: Schema.Literal("d1"), table: Schema.String, row: Row });
const RoomRow = Schema.Struct({
  type: Schema.Literal("room"),
  document: DocumentId,
  table: Schema.String,
  row: Row,
});
export const Entry = Schema.Union([D1Row, RoomRow]);
export type Entry = typeof Entry.Type;
const Counts = Schema.Struct({ d1: Schema.Int, room: Schema.Int });
const Trailer = Schema.Struct({
  type: Schema.Literal("trailer"),
  counts: Counts,
  sha256: Sha256Hex,
});
const Line = Schema.fromJsonString(Schema.Union([Header, D1Row, RoomRow, Trailer]));
const encode = Schema.encodeEffect(Line);
const decode = Schema.decodeEffect(Line);
export class InvalidArchive extends Schema.TaggedError<
  InvalidArchive,
  { readonly brand: unique symbol }
>()("InvalidArchive", { message: Schema.String }) {}
const invalid = (message: string) => new InvalidArchive({ message });

/** Allocate a digest for each stream subscription; only one encoded row is needed at a time. */
export const archive = <E, R>(version: string, entries: Stream.Stream<Entry, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const createdAt = yield* DateTime.now;
      const digest = createHash("sha256");
      const counts = { d1: 0, room: 0 };
      const records = Stream.concat(
        Stream.succeed(
          Header.make({ type: "header", appVersion: version, formatVersion: 1, createdAt }),
        ),
        entries,
      ).pipe(
        Stream.mapEffect((value) =>
          Effect.gen(function* () {
            const encoded = yield* encode(value);
            const line = encoded + "\n";
            digest.update(line);
            if (value.type !== "header") counts[value.type]++;
            return line;
          }),
        ),
      );
      const trailer = Stream.fromEffect(
        Effect.suspend(() =>
          encode({ type: "trailer", counts, sha256: Sha256Hex.make(digest.digest("hex")) }),
        ).pipe(Effect.map((line) => line + "\n")),
      );
      return Stream.concat(records, trailer).pipe(Stream.encodeText);
    }),
  );

/**
 * A consumer may stage entries as they arrive. Publish them only once this returns the verified counts.
 * With `appVersion`, an archive another version of the app wrote is refused at its header.
 */
export const readArchive = <E, R, E2, R2>(
  bytes: Stream.Stream<Uint8Array, E, R>,
  stage: (entry: Entry) => Effect.Effect<void, E2, R2>,
  appVersion?: string,
) =>
  Effect.gen(function* () {
    const digest = createHash("sha256");
    const counts = { d1: 0, room: 0 };
    let started = false;
    let complete = false;
    const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const utf8Error = () => invalid("The backup is not valid UTF-8.");
    const text = bytes.pipe(
      Stream.mapEffect((chunk) =>
        Effect.try({ try: () => utf8.decode(chunk, { stream: true }), catch: utf8Error }),
      ),
      Stream.concat(Stream.fromEffect(Effect.try({ try: () => utf8.decode(), catch: utf8Error }))),
    );
    let unterminated = 0;
    yield* text.pipe(
      Stream.tap((chunk) =>
        Effect.gen(function* () {
          if (String.includes("\r")(chunk))
            return yield* invalid("Backup records require LF line endings.");
          // loop: reject an oversized record immediately, before buffering the rest.
          for (const segment of String.split(chunk, /(?<=\n)/u)) {
            unterminated += segment.length;
            if (unterminated > 32 * 1024 * 1024)
              return yield* invalid("Backup record is too large.");
            if (String.endsWith("\n")(segment)) unterminated = 0;
          }
          return undefined;
        }),
      ),
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.gen(function* () {
          if (complete) return yield* invalid("Data follows the backup trailer.");
          const value = yield* decode(line).pipe(
            Effect.mapError(() => invalid("Invalid backup record.")),
          );
          if (!started && value.type !== "header") return yield* invalid("Missing backup header.");
          if (value.type === "trailer") {
            if (
              value.sha256 !== digest.digest("hex") ||
              counts.d1 !== value.counts.d1 ||
              counts.room !== value.counts.room
            )
              return yield* invalid("The backup checksum or row counts differ.");
            complete = true;
            return undefined;
          }
          digest.update(line + "\n");
          if (value.type === "header") {
            if (started) return yield* invalid("Duplicate backup header.");
            if (Predicate.isString(appVersion) && value.appVersion !== appVersion)
              return yield* invalid(
                `This backup was made by version ${value.appVersion} and this deployment runs ${appVersion}. Restore it into a deployment of version ${value.appVersion}.`,
              );
            started = true;
          } else {
            counts[value.type]++;
            yield* stage(value);
          }
          return undefined;
        }),
      ),
    );
    if (!complete || unterminated !== 0)
      return yield* invalid("Missing or incomplete backup trailer.");
    return counts;
  });
