import { createHash, timingSafeEqual } from "node:crypto";
import { DocumentId, NotFound } from "@prddd/contract/hosted";
import { Array, Effect, Option, Predicate, Record, Schema, Stream } from "effect";
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import pkg from "../package.json" with { type: "json" };
import { HostedEnv } from "./env.ts";
import { restore } from "./backup/restore.ts";
import { archive, Entry, InvalidArchive, Row } from "./backup/archive.ts";
import {
  accountSecrets,
  deploymentTables,
  identifier,
  included,
  tableNames,
} from "./backup/tables.ts";

const invalid = () => new InvalidArchive({ message: "A stored backup row could not be read." });
const entriesOf = (db: D1Database, table: string, reservations = false) =>
  Stream.paginate(0, (offset) =>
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
              `select ${projection} from ${identifier(table)} order by rowid limit ? offset ?`,
            )
            .bind(pageSize, offset)
            .all(),
        catch: invalid,
      });
      const rows = yield* Schema.decodeUnknownEffect(Schema.Array(Row))(result.results);
      return [
        table === "account"
          ? Array.map(rows, (row) =>
              Array.reduce(accountSecrets, row, (acc, key) => Record.set(acc, key, null)),
            )
          : rows,
        rows.length === pageSize ? Option.some(offset + pageSize) : Option.none(),
      ] as const;
    }),
  );
const hash = (value: string) => createHash("sha256").update(value).digest();
const authorized = (env: typeof HostedEnv.Service) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const supplied = Headers.get(request.headers, "authorization");
    if (
      !Predicate.hasProperty(env, "OPERATOR_TOKEN") ||
      !Predicate.isString(env.OPERATOR_TOKEN) ||
      env.OPERATOR_TOKEN === "" ||
      Option.isNone(supplied)
    )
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
        const d1 = Stream.fromIterable(names).pipe(
          Stream.flatMap((table) =>
            entriesOf(
              DB,
              table,
              Array.some(schema, (row) => row.name === "workspace_invitations"),
            ).pipe(Stream.map((row): Entry => ({ type: "d1", table, row }))),
          ),
        );
        const rooms = entriesOf(DB, "documents").pipe(
          Stream.flatMap((row) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const document = yield* Schema.decodeUnknownEffect(DocumentId)(row.id);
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
        return yield* restore(bindings, request.stream).pipe(
          Effect.flatMap((counts) => HttpServerResponse.json(counts)),
          Effect.catch((error) =>
            Effect.succeed(
              HttpServerResponse.text(
                error instanceof Error && error.name === "Occupied"
                  ? "Restore requires an empty deployment."
                  : "The archive could not be restored.",
                { status: Predicate.isTagged(error, "Occupied") ? 409 : 400 },
              ),
            ),
          ),
        );
      }),
    );
  }),
);
