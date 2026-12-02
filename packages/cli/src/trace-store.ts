import {
  Note,
  NoteId,
  NoteRecord,
  Notes,
  SessionId,
  TaskId,
  WellFormedText as Text,
} from "@prddd/contract";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import {
  Array,
  Context,
  DateTime,
  Effect,
  ErrorReporter,
  Layer,
  Path,
  Random,
  Schema,
  String,
  Struct,
} from "effect";
import { HttpServerRespondable, HttpServerResponse } from "effect/http";
import { Model } from "effect/schema";
import { SqlClient, SqlSchema } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

import { MainCheckout } from "./main-checkout.ts";
import { migration as operations } from "./migrations/0004_operations.ts";
import { migration as usageReports } from "./migrations/0005_usage_reports.ts";
import { migration as planDecisions } from "./migrations/0006_plan_decisions.ts";
import { migration as operationLeases } from "./migrations/0007_operation_leases.ts";
import { migration as judgeExamples } from "./migrations/0008_judge_examples.ts";
import { migration as init } from "./migrations/0001_init.ts";
import { migration as notes } from "./migrations/0002_notes.ts";
import { migration as noteLabels } from "./migrations/0003_note_labels.ts";

/** How many secrets of each kind redaction replaced in a session's log. */
const Redactions = Schema.Record(Text, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));

/**
 * A `sessions` row, declared once: its redacted log and what is known of the run that wrote it.
 * `redactions` is JSON text in the row and an object in memory, and `storedAt` is stamped by the store,
 * so a session handed to it has none. Column names are camelCase through the client's name
 * transforms. Sessions are never updated.
 */
const Sessions = Model.Struct({
  agent: Schema.NullOr(Text),
  endedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  id: SessionId,
  log: Text,
  model: Schema.NullOr(Text),
  redactions: Model.JsonFromString(Redactions),
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  storedAt: Model.GeneratedByApp(Schema.DateTimeUtcFromString),
  taskId: TaskId,
});

/** A session to store, as a caller hands it to `put`: Model's `jsonCreate` variant. */
export const SessionRecord = Model.extract(Sessions, "jsonCreate");
export type SessionRecord = typeof SessionRecord.Type;

/** A session as the store gives it back: the record and when it was stored. */
export const StoredSession = Model.extract(Sessions, "json");
export type StoredSession = typeof StoredSession.Type;

/** The row `put` inserts and the row `get` selects. */
const SessionInsert = Model.extract(Sessions, "insert");
const SessionRow = Model.extract(Sessions, "select");

/** The `notes` row `addNote` inserts and the row the reads select. `resolveNote` updates two columns in place. */
const NoteInsert = Model.extract(Notes, "insert");
const NoteRow = Model.extract(Notes, "select");

const ID_CHARACTERS = String.split("abcdefghijklmnopqrstuvwxyz0123456789", "");

/** A fresh note id: `n_` and twelve characters of [a-z0-9]. */
const newNoteId = Effect.map(
  Effect.forEach(Array.range(1, 12), () => Random.choice(ID_CHARACTERS)),
  (picks) => NoteId.make(`n_${Array.join(picks, "")}`),
);

/**
 * No session with this id is stored. Served, it is a `404` with its message, an answer the sessions
 * route owes, so the server does not report it.
 */
export class SessionNotFound
  extends Schema.TaggedError<SessionNotFound, { readonly brand: unique symbol }>()(
    "SessionNotFound",
    { id: SessionId },
  )
  implements HttpServerRespondable.Respondable
{
  override get message() {
    return `No session ${this.id} in cairn.db`;
  }

  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.text(this.message, { status: 404 }));
  }

  override readonly [ErrorReporter.ignore] = true;
}

/** No note with this id is stored. */
export class NoteNotFound extends Schema.TaggedError<
  NoteNotFound,
  { readonly brand: unique symbol }
>()("NoteNotFound", { id: NoteId }) {
  override get message() {
    return `No note ${this.id} in cairn.db`;
  }
}

/** Why the store could not answer: SQLite failed, or a row does not decode. */
export type TraceStoreError = SqlError | Schema.SchemaError;

/**
 * The SQLite client the store runs on. Columns are snake_case in SQL and camelCase in rows. WAL
 * and a five-second busy timeout are the client's defaults, so parallel tasks can store at once.
 */
export const sqliteClient = (filename: string, readonly = false) =>
  SqliteClient.layer({
    filename,
    readonly,
    transformQueryNames: String.camelToSnake,
    transformResultNames: String.snakeToCamel,
  });

export const readNotes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* SqlSchema.findAll({
    Request: Schema.Void,
    Result: NoteRow,
    execute: () => sql`select * from notes order by at, id`,
  })(undefined);
});

/** Runs the migrations that have not run yet. Listed here, so a bundled CLI scans no directory. */
export const migrations = SqliteMigrator.layer({
  loader: SqliteMigrator.fromRecord({
    "0001_init": init,
    "0002_notes": notes,
    "0003_note_labels": noteLabels,
    "0004_operations": operations,
    "0005_usage_reports": usageReports,
    "0006_plan_decisions": planDecisions,
    "0007_operation_leases": operationLeases,
    "0008_judge_examples": judgeExamples,
  }),
});

/** Stores redacted sessions and notes in `.cairn/cairn.db` and reads them back. */
export class TraceStore extends Context.Service<
  TraceStore,
  {
    /** Stores a session, stamped with the current time. An id already stored fails, as does text with a lone surrogate. */
    readonly put: (
      session: SessionRecord & { readonly usageReport?: string },
    ) => Effect.Effect<void, TraceStoreError>;
    /** The stored session with this id. */
    readonly get: (
      id: SessionId,
    ) => Effect.Effect<StoredSession, SessionNotFound | TraceStoreError>;
    /** Stores a note, giving it a fresh id and the current time, and returns it. */
    readonly addNote: (note: NoteRecord) => Effect.Effect<Note, TraceStoreError>;
    /** Marks a note resolved now, changing nothing else, and returns it; a resolved note is returned as it is. */
    readonly resolveNote: (id: NoteId) => Effect.Effect<Note, NoteNotFound | TraceStoreError>;
    /** Every stored note, oldest first. */
    readonly notes: Effect.Effect<ReadonlyArray<Note>, TraceStoreError>;
  }
>()("@prddd/cli/TraceStore") {
  /** The store on whichever `SqlClient` the environment provides, after its migrations run. */
  static readonly layerSql = Layer.effect(
    TraceStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const insert = SqlSchema.void({
        Request: SessionInsert,
        execute: (row) => sql`insert into sessions ${sql.insert(row)}`,
      });

      const select = SqlSchema.findOneOption({
        Request: SessionId,
        Result: SessionRow,
        execute: (id) => sql`select * from sessions where id = ${id}`,
      });

      const put = Effect.fn("TraceStore.put")(function* (
        session: SessionRecord & { readonly usageReport?: string },
      ) {
        const storedAt = yield* DateTime.now;
        yield* Effect.gen(function* () {
          yield* insert(Struct.assign(Struct.omit(session, ["usageReport"]), { storedAt }));
          if (session.usageReport !== undefined)
            yield* sql`insert into usage_reports(session_id, report, stored_at) values (${session.id}, ${session.usageReport}, ${DateTime.formatIso(storedAt)})`;
        }).pipe(sql.withTransaction);
      });

      const get = Effect.fn("TraceStore.get")(function* (id: SessionId) {
        const row = yield* select(id);
        return yield* Effect.fromOption(row).pipe(
          Effect.mapError(() => new SessionNotFound({ id })),
        );
      });

      const insertNote = SqlSchema.void({
        Request: NoteInsert,
        execute: (row) => sql`insert into notes ${sql.insert(row)}`,
      });

      // Only an open row may take the resolve transition. Concurrent resolvers retain
      // the timestamp of the first successful update.
      const resolveOpenNote = SqlSchema.void({
        Request: Schema.Struct({ id: NoteId, resolvedAt: Schema.DateTimeUtcFromString }),
        execute: ({ id, resolvedAt }) =>
          sql`update notes set status = 'resolved', resolved_at = ${resolvedAt}
              where id = ${id} and status = 'open'`,
      });

      const selectNote = SqlSchema.findOneOption({
        Request: NoteId,
        Result: NoteRow,
        execute: (id) => sql`select * from notes where id = ${id}`,
      });

      const addNote = Effect.fn("TraceStore.addNote")(function* (note: NoteRecord) {
        const [id, at] = yield* Effect.all([newNoteId, DateTime.now]);
        const stored: Note = Struct.assign(note, { at, id });
        yield* insertNote(stored);
        return stored;
      });

      const getNote = Effect.fn("TraceStore.getNote")(function* (id: NoteId) {
        const found = yield* selectNote(id);
        return yield* Effect.fromOption(found).pipe(
          Effect.mapError(() => new NoteNotFound({ id })),
        );
      });

      const resolveNote = Effect.fn("TraceStore.resolveNote")(function* (id: NoteId) {
        const note = yield* getNote(id);
        if (note.status === "resolved") {
          return note;
        }
        const resolvedAt = yield* DateTime.now;
        yield* resolveOpenNote({ id, resolvedAt });
        // Another connection can win the transition after our read. Return the persisted winner.
        return yield* getNote(id);
      });

      return TraceStore.of({
        addNote,
        get,
        notes: readNotes.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        put,
        resolveNote,
      });
    }),
  ).pipe(Layer.provide(migrations));

  /** The store on a SQLite file, or on `:memory:`. */
  static readonly layerAt = (filename: string) =>
    TraceStore.layerSql.pipe(Layer.provide(sqliteClient(filename)));

  /** A fresh in-memory store, for tests. */
  static readonly layerMemory = TraceStore.layerAt(":memory:");

  /** The store on `.cairn/cairn.db` in the main checkout, which every worktree shares. */
  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const checkout = yield* MainCheckout;
      const path = yield* Path.Path;
      const root = yield* checkout.root;
      return TraceStore.layerAt(path.join(root, ".cairn", "cairn.db"));
    }),
  );
}
