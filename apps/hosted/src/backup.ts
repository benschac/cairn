import { createHash, timingSafeEqual } from "node:crypto";
import { DocumentId, NotFound } from "@prddd/contract/hosted";
import { Array, Chunk, Effect, Exit, Option, Predicate, Record, Schema, Stream } from "effect";
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import pkg from "../package.json" with { type: "json" };
import { presentSecret } from "./config.ts";
import { HostedEnv } from "./env.ts";
import { erase, restore } from "./backup/restore.ts";
import {
  archive,
  Entry,
  InvalidArchive,
  maxArchiveParts as maxParts,
  Row,
} from "@prddd/contract/hosted/archive";
import {
  accountSecrets,
  deploymentTables,
  identifier,
  included,
  tableNames,
} from "./backup/tables.ts";

const invalid = () => new InvalidArchive({ message: "A stored backup row could not be read." });
const cursorColumn = "__backup_cursor";
/** A table's rows in rowid order. Each page starts after the last rowid read, so a delete cannot shift a row out. */
const entriesOf = (db: D1Database, table: string, reservations = false) =>
  Stream.paginate(0, (after) =>
    Effect.gen(function* () {
      const pageSize = 50;
      const projection =
        table === "account"
          ? "id,accountId,providerId,userId,scope,password,createdAt,updatedAt"
          : table === "usage" && reservations
            ? "workspace_id,max(0,members-(select count(*) from workspace_invitations i where i.workspace_id=usage.workspace_id and i.status='pending')) as members,prds,private_prds,public_prds"
            : "*";
      const result = yield* Effect.tryPromise({
        try: () =>
          db
            .prepare(
              `select rowid as ${cursorColumn},${projection} from ${identifier(table)} where rowid>? order by rowid limit ?`,
            )
            .bind(after, pageSize)
            .all(),
        catch: invalid,
      });
      const page = yield* Schema.decodeUnknownEffect(Schema.Array(Row))(result.results);
      const next = Option.flatMap(Array.last(page), (row) =>
        Option.filter(Record.get(row, cursorColumn), Predicate.isNumber),
      );
      const rows = Array.map(page, (row) => Record.remove(row, cursorColumn));
      return [
        table === "account"
          ? Array.map(rows, (row) =>
              Array.reduce(accountSecrets, row, (acc, key) => Record.set(acc, key, null)),
            )
          : rows,
        page.length === pageSize ? next : Option.none(),
      ] as const;
    }),
  );
/** Cloudflare refuses a request body over 100 MB, so the CLI sends an archive in parts of 32 MiB. */
const partLimit = 64 * 1024 * 1024;
const uploadKey = (run: string, part: number) => `admin-upload/${run}/${part}`;
const Run = Schema.String.check(Schema.isUUID());
const Upload = Schema.Struct({
  run: Run,
  part: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: maxParts - 1 }),
  ),
});
const Finish = Schema.Struct({
  run: Run,
  parts: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: maxParts }),
  ),
});
const ContentLength = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
const partTooLarge = new InvalidArchive({ message: "An archive part is over its limit." });
const missingPart = new InvalidArchive({ message: "An uploaded archive part is missing." });
/** The counts, or why the archive was refused. */
const answer = <E>(restored: Effect.Effect<{ readonly d1: number; readonly room: number }, E>) =>
  restored.pipe(
    Effect.flatMap((counts) => HttpServerResponse.json(counts)),
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.text(
          Predicate.isTagged(error, "Occupied")
            ? "Restore requires an empty deployment."
            : Schema.is(InvalidArchive)(error)
              ? error.message
              : "The archive could not be restored.",
          { status: Predicate.isTagged(error, "Occupied") ? 409 : 400 },
        ),
      ),
    ),
  );
const hash = (value: string) => createHash("sha256").update(value).digest();
const authorized = (env: typeof HostedEnv.Service) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const supplied = Headers.get(request.headers, "authorization");
    if (!presentSecret(env.OPERATOR_TOKEN) || Option.isNone(supplied))
      return yield* new NotFound({ message: "No such route." });
    if (!timingSafeEqual(hash(supplied.value), hash("Bearer " + env.OPERATOR_TOKEN)))
      return yield* new NotFound({ message: "No such route." });
    return env;
  });
export const BackupRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const env = yield* HostedEnv;
    yield* router.add(
      "GET",
      "/api/admin/backup",
      Effect.gen(function* () {
        const { DB, ROOMS } = yield* authorized(env);
        const present = yield* Effect.promise(() =>
          DB.prepare("select name from sqlite_master where type='table'").all(),
        );
        const schema = yield* Schema.decodeUnknownEffect(tableNames)(present.results).pipe(
          Effect.orDie,
        );
        const names = included(deploymentTables, schema);
        // Rooms are exported only for the documents the D1 pass wrote, so a document created
        // during the export never leaves its room in the archive without its D1 row.
        let documents = Chunk.empty<DocumentId>();
        const d1 = Stream.fromIterable(names).pipe(
          Stream.flatMap((table) =>
            entriesOf(
              DB,
              table,
              Array.some(schema, (row) => row.name === "workspace_invitations"),
            ).pipe(Stream.map((row): Entry => ({ type: "d1", table, row }))),
          ),
          Stream.tap((entry) =>
            entry.table === "documents"
              ? Schema.decodeUnknownEffect(DocumentId)(entry.row.id).pipe(
                  Effect.map((document) => {
                    documents = Chunk.append(documents, document);
                  }),
                )
              : Effect.void,
          ),
        );
        const rooms = Stream.suspend(() => Stream.fromIterable(documents)).pipe(
          Stream.flatMap((document) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const body = yield* Effect.tryPromise({
                  try: () => ROOMS.getByName(document).backup(document),
                  catch: invalid,
                });
                return Stream.fromReadableStream({ evaluate: () => body, onError: invalid }).pipe(
                  Stream.decodeText(),
                  Stream.splitLines,
                  Stream.mapEffect((line) =>
                    Schema.decodeEffect(Schema.fromJsonString(Entry))(line),
                  ),
                );
              }),
            ),
          ),
        );
        return HttpServerResponse.stream(archive(pkg.version, Stream.concat(d1, rooms)), {
          contentType: "application/x-ndjson",
        });
      }),
    );
    yield* router.add(
      "POST",
      "/api/admin/restore",
      Effect.gen(function* () {
        const bindings = yield* authorized(env);
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* answer(restore(bindings, request.stream));
      }),
    );
    // An archive larger than one request body arrives in numbered parts, then restores as one stream.
    yield* router.add(
      "PUT",
      "/api/admin/restore/:run/:part",
      Effect.gen(function* () {
        const { BLOBS, DB } = yield* authorized(env);
        const { run, part } = yield* HttpRouter.schemaPathParams(Upload);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const tooLarge = HttpServerResponse.text("An archive part may hold at most 64 MiB.", {
          status: 413,
        });
        const declared = yield* Option.match(Headers.get(request.headers, "content-length"), {
          onNone: () => Effect.succeedNone,
          onSome: (value) =>
            Schema.decodeEffect(ContentLength)(value).pipe(Effect.map(Option.some)),
        });
        if (Option.exists(declared, (bytes) => bytes > partLimit)) return tooLarge;
        // The body is counted as it is read and refused once it passes the limit or its own length,
        // so no more than the limit is ever held.
        const limit = Option.getOrElse(declared, () => partLimit);
        let seen = 0;
        const body = request.stream.pipe(
          Stream.mapEffect((chunk) => {
            seen += chunk.byteLength;
            return seen > limit ? Effect.fail(partTooLarge) : Effect.succeed(chunk);
          }),
        );
        yield* Effect.tryPromise(() =>
          DB.prepare("insert or ignore into admin_restore_runs values(?,unixepoch())")
            .bind(run)
            .run(),
        );
        const key = uploadKey(run, part);
        const stored = yield* Effect.exit(
          Option.match(declared, {
            // R2 takes a stream of known length, so a declared part goes straight through.
            onSome: (bytes) =>
              Effect.suspend(() => {
                const sized = new FixedLengthStream(bytes);
                return Effect.tryPromise(() =>
                  Promise.all([
                    BLOBS.put(key, sized.readable),
                    Stream.toReadableStream(body).pipeTo(sized.writable),
                  ]),
                ).pipe(Effect.asVoid);
              }),
            onNone: () =>
              Stream.runCollect(body).pipe(
                Effect.flatMap((chunks) =>
                  Effect.tryPromise(() =>
                    BLOBS.put(key, new Blob(Array.fromIterable(chunks))),
                  ).pipe(Effect.asVoid),
                ),
              ),
          }),
        );
        if (seen > limit) return tooLarge;
        if (Exit.isFailure(stored))
          return HttpServerResponse.text("Invalid archive part.", { status: 400 });
        return HttpServerResponse.empty({ status: 204 });
      }).pipe(
        Effect.catchTag("SchemaError", () =>
          Effect.succeed(HttpServerResponse.text("Invalid archive part.", { status: 400 })),
        ),
      ),
    );
    yield* router.add(
      "POST",
      "/api/admin/restore/:run",
      Effect.gen(function* () {
        const bindings = yield* authorized(env);
        const { run, parts } = yield* HttpRouter.schemaParams(Finish).pipe(
          Effect.mapError(() => new InvalidArchive({ message: "Invalid archive part count." })),
        );
        const keys = Array.makeBy(parts, (part) => uploadKey(run, part));
        const input = Stream.fromIterable(keys).pipe(
          Stream.flatMap((key) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const object = yield* Effect.tryPromise({
                  try: () => bindings.BLOBS.get(key),
                  catch: () => missingPart,
                });
                if (object === null) return yield* missingPart;
                return Stream.fromReadableStream({
                  evaluate: () => object.body,
                  onError: () => missingPart,
                });
              }),
            ),
          ),
        );
        return yield* answer(
          restore(bindings, input).pipe(Effect.ensuring(Effect.ignore(erase(bindings, run)))),
        );
      }).pipe(
        Effect.catchTag("InvalidArchive", (error) =>
          Effect.succeed(HttpServerResponse.text(error.message, { status: 400 })),
        ),
      ),
    );
  }),
);
