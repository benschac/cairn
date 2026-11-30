import { Sha256Hex } from "@prddd/contract";
import {
  PlanRecord,
  SharedTrace,
  newId,
  NotFound,
  RevisionId,
  type PlanUpload,
  type Author,
  type DocumentId,
} from "@prddd/contract/hosted";
import { Array, DateTime, Effect, Equal, Option, Schema, String } from "effect";
import { Hex } from "effect/encoding";
import { SqlClient } from "effect/sql";
import { RoomWrites } from "./writes.ts";

const traceJson = Schema.fromJsonString(SharedTrace),
  recordJson = Schema.fromJsonString(PlanRecord);
export const makePlans = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const writes = yield* RoomWrites;
  const latest = sql<{
    record: string;
    hash: Sha256Hex;
  }>`select record,hash from plan_records order by n desc limit 1`.pipe(
    Effect.map(Array.head),
    Effect.orDie,
  );
  const read = Effect.gen(function* () {
    const row = yield* latest.pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.mapError(() => new NotFound({ message: "No plan has been uploaded." })),
    );
    const chunks = yield* sql<{
      body: string;
    }>`select body from plan_snapshots where hash=${row.hash} order by part`.pipe(Effect.orDie);
    const snapshot = yield* Schema.decodeEffect(traceJson)(
      Array.join(
        Array.map(chunks, (p) => p.body),
        "",
      ),
    ).pipe(Effect.orDie);
    const record = yield* Schema.decodeEffect(recordJson)(row.record).pipe(Effect.orDie);
    return { snapshot, record, hash: row.hash };
  });
  const upload = Effect.fn("room.uploadPlan")(function* (
    input: PlanUpload & { documentId: DocumentId; epoch: number; author: Author },
  ) {
    const txt = yield* Schema.encodeEffect(traceJson)(input.snapshot).pipe(Effect.orDie);
    const bytes = yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt)),
    );
    const hash = Sha256Hex.make(Hex.encode(new Uint8Array(bytes)));
    const recordId = yield* newId.planRecord;
    const at = yield* DateTime.now;
    const original = input.source?.prd ?? null;
    const change = (next: typeof writes.seq) =>
      Effect.gen(function* () {
        const prd = yield* sql<{
          id: RevisionId;
        }>`select id from revisions where kind='prd' and hash=${original} order by number desc limit 1`.pipe(
          Effect.map(Array.head),
          Effect.orDie,
        );
        const spec = yield* sql<{
          id: RevisionId;
        }>`select revision as id from current where kind='spec'`.pipe(
          Effect.map(Array.head),
          Effect.orDie,
        );
        const record: PlanRecord = {
          id: recordId,
          documentId: input.documentId,
          manifestHash: input.manifestHash,
          uploadedAt: at,
          uploadedBy: input.author,
          source: {
            prdHash: original,
            prdRevision: Option.getOrNull(Option.map(prd, (r) => r.id)),
            specRevision: Option.getOrNull(Option.map(spec, (r) => r.id)),
          },
        };
        const current = yield* latest;
        if (Option.isSome(current) && current.value.hash === hash) {
          const old = yield* Schema.decodeEffect(recordJson)(current.value.record).pipe(
            Effect.orDie,
          );
          if (old.manifestHash === input.manifestHash && Equal.equals(old.source, record.source))
            return { result: old, messages: [] };
        }
        const encoded = yield* Schema.encodeEffect(recordJson)(record).pipe(Effect.orDie);
        // Split on Unicode code points so a large trace fits SQLite's per-value limit and preserves text.
        const chunks = Array.fromIterable(String.matchAll(/[\s\S]{1,32768}/gu)(txt));
        yield* Effect.forEach(chunks, ([part], n) =>
          sql`insert or ignore into plan_snapshots(hash,part,body) values(${hash},${n},${part})`.pipe(
            Effect.orDie,
          ),
        );
        yield* sql`insert into plan_records(id,record,hash) values(${recordId},${encoded},${hash})`.pipe(
          Effect.orDie,
        );
        const seq = yield* next;
        return { result: record, messages: [{ type: "trace" as const, hash, seq }] };
      });
    if (input.clientId === undefined)
      return yield* writes
        .accept(input.epoch, change)
        .pipe(Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }));
    const key = yield* Schema.encodeEffect(
      Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, Schema.String])),
    )([
      "plan",
      input.author.principal.kind === "user"
        ? input.author.principal.userId
        : input.author.principal.kind === "agent"
          ? input.author.principal.agentId
          : "anonymous",
      input.clientId,
    ]).pipe(Effect.orDie);
    return yield* writes
      .acceptOnce({ clientId: key, epoch: input.epoch, result: PlanRecord }, change)
      .pipe(Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }));
  });
  return {
    read,
    upload,
    hash: latest.pipe(Effect.map(Option.map((r) => r.hash)), Effect.map(Option.getOrNull)),
  };
});
