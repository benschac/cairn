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
  Option,
  Path,
  Random,
  Schema,
  String,
  Struct,
} from "effect";
import { HttpServerRespondable, HttpServerResponse } from "effect/http";
import { Model } from "effect/schema";
import { SqlClient, SqlSchema } from "effect/sql";
import { Purpose, Shares, type Allocation, type UsageCall } from "@prddd/core/usage";
import type { TimedSession } from "@prddd/core/trace-usage";
import { AllowanceSnapshot } from "@prddd/core/allowance";
import type { SqlError } from "effect/sql/SqlError";

import { MainCheckout } from "./main-checkout.ts";
import { migration as operations } from "./migrations/0004_operations.ts";
import { migration as usageReports } from "./migrations/0005_usage_reports.ts";
import { migration as planDecisions } from "./migrations/0006_plan_decisions.ts";
import { migration as operationLeases } from "./migrations/0007_operation_leases.ts";
import { migration as judgeExamples } from "./migrations/0008_judge_examples.ts";
import { migration as usageCalls } from "./migrations/0009_usage_calls.ts";
import { migration as allowanceSnapshots } from "./migrations/0010_allowance_snapshots.ts";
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
  /** The session that started this one, when it is a subagent. */
  parentId: Schema.NullOr(SessionId),
  /** What the session was for, when the caller said. */
  purpose: Schema.NullOr(Purpose),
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

/** The `usage_calls` row `put` and `addUsageCalls` insert and the reads select. Counts a log did not report are null. */
const UsageCallRow = Schema.Struct({
  at: Text,
  cachedInput: Schema.NullOr(Schema.Int),
  callKey: Text,
  input: Schema.NullOr(Schema.Int),
  model: Schema.NullOr(Text),
  output: Schema.NullOr(Schema.Int),
  reasoning: Schema.NullOr(Text),
  reasoningTokens: Schema.NullOr(Schema.Int),
  sessionId: SessionId,
});

/** The `allocations` row: the share of a session one task owns. */
const AllocationRow = Schema.Struct({
  sessionId: SessionId,
  share: Schema.Finite,
  taskId: TaskId,
});

/** A session's allowance snapshots, as `put` takes them. */
export type SnapshotRecord = Omit<AllowanceSnapshot, "sessionId">;

/** The per-call usage of a session, as the store keeps it: a call is told apart by its `callKey`. */
export type UsageRecord = Omit<UsageCall, "sessionId">;

const UsageCallKeys = [
  "at",
  "cachedInput",
  "callKey",
  "input",
  "model",
  "output",
  "reasoning",
  "reasoningTokens",
] as const;

/** What `usage` reads of a session: its task and how it is linked. */
const UsageSessionRow = Schema.Struct({
  agent: Schema.NullOr(Text),
  endedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  id: SessionId,
  parentId: Schema.NullOr(SessionId),
  purpose: Schema.NullOr(Purpose),
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  taskId: Schema.NullOr(TaskId),
});

/** How many `usage_calls` rows one insert binds: 500 rows of 9 values is far below SQLite's 32766. */
const CALLS_PER_INSERT = 500;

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

/** A split was asked for a subagent: its usage follows its parent, so only the root session is split. */
export class SubagentNotSplit extends Schema.TaggedError<
  SubagentNotSplit,
  { readonly brand: unique symbol }
>()("SubagentNotSplit", { id: SessionId, parentId: SessionId }) {
  override get message() {
    return `Session ${this.id} is a subagent of ${this.parentId}; split ${this.parentId} instead`;
  }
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
    "0009_usage_calls": usageCalls,
    "0010_allowance_snapshots": allowanceSnapshots,
  }),
});

/** Stores redacted sessions and notes in `.cairn/cairn.db` and reads them back. */
export class TraceStore extends Context.Service<
  TraceStore,
  {
    /**
     * Stores a session, stamped with the current time, with its per-call usage when it has any. An id
     * already stored fails, as does text with a lone surrogate or a parent that is not stored.
     */
    readonly put: (
      session: SessionRecord & {
        readonly usageReport?: string;
        readonly calls?: ReadonlyArray<UsageRecord>;
        readonly snapshots?: ReadonlyArray<SnapshotRecord>;
      },
    ) => Effect.Effect<void, SessionNotFound | TraceStoreError>;
    /** Stores a session's calls the store does not have yet; a call it has, by its `callKey`, is left as it is. */
    readonly addUsageCalls: (
      id: SessionId,
      calls: ReadonlyArray<UsageRecord>,
    ) => Effect.Effect<void, TraceStoreError>;
    /**
     * Splits a session between tasks, replacing any split it had; no shares clears it. Shares lie in
     * `(0, 1]` and add up to at most 1, and a task has one.
     */
    readonly allocate: (
      id: SessionId,
      shares: typeof Shares.Encoded,
    ) => Effect.Effect<void, SessionNotFound | SubagentNotSplit | TraceStoreError>;
    /** Every session, call and allocation: what `taskUsageOf` takes. */
    readonly usage: Effect.Effect<
      {
        readonly sessions: ReadonlyArray<TimedSession>;
        readonly calls: ReadonlyArray<UsageCall>;
        readonly allocations: ReadonlyArray<Allocation>;
      },
      TraceStoreError
    >;
    /** Every stored allowance snapshot, oldest first: what `allowanceOf` takes. */
    readonly allowanceSnapshots: Effect.Effect<ReadonlyArray<AllowanceSnapshot>, TraceStoreError>;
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

      const get = Effect.fn("TraceStore.get")(function* (id: SessionId) {
        const row = yield* select(id);
        return yield* Effect.fromOption(row).pipe(
          Effect.mapError(() => new SessionNotFound({ id })),
        );
      });

      const insertCalls = SqlSchema.void({
        Request: Schema.NonEmptyArray(UsageCallRow),
        execute: (rows) => sql`insert into usage_calls ${sql.insert(rows)} on conflict do nothing`,
      });

      const addUsageCalls = Effect.fn("TraceStore.addUsageCalls")(function* (
        id: SessionId,
        calls: ReadonlyArray<UsageRecord>,
      ) {
        const rows = Array.map(calls, (call) =>
          Struct.assign(Struct.pick(call, UsageCallKeys), { sessionId: id }),
        );
        // Nine bound values a row: batches stay under SQLite's limit on variables in one statement.
        yield* Effect.forEach(Array.chunksOf(rows, CALLS_PER_INSERT), insertCalls, {
          discard: true,
        });
      });

      const insertSnapshots = SqlSchema.void({
        Request: Schema.NonEmptyArray(AllowanceSnapshot),
        execute: (rows) =>
          sql`insert into allowance_snapshots ${sql.insert(rows)} on conflict do nothing`,
      });

      const put = Effect.fn("TraceStore.put")(function* (
        session: SessionRecord & {
          readonly usageReport?: string;
          readonly calls?: ReadonlyArray<UsageRecord>;
          readonly snapshots?: ReadonlyArray<SnapshotRecord>;
        },
      ) {
        const storedAt = yield* DateTime.now;
        yield* Effect.gen(function* () {
          if (session.parentId !== null) yield* get(session.parentId);
          yield* insert(
            Struct.assign(Struct.omit(session, ["usageReport", "calls", "snapshots"]), {
              storedAt,
            }),
          );
          if (session.usageReport !== undefined)
            yield* sql`insert into usage_reports(session_id, report, stored_at) values (${session.id}, ${session.usageReport}, ${DateTime.formatIso(storedAt)})`;
          if (session.calls !== undefined) yield* addUsageCalls(session.id, session.calls);
          const snapshots = Array.map(
            Option.getOrElse(Option.fromUndefinedOr(session.snapshots), () => []),
            (snapshot) => Struct.assign(snapshot, { sessionId: session.id }),
          );
          // Six bound values a row: batches stay under SQLite's limit on variables in one statement.
          yield* Effect.forEach(Array.chunksOf(snapshots, CALLS_PER_INSERT), insertSnapshots, {
            discard: true,
          });
        }).pipe(sql.withTransaction);
      });

      const insertAllocations = SqlSchema.void({
        Request: Schema.NonEmptyArray(AllocationRow),
        execute: (rows) => sql`insert into allocations ${sql.insert(rows)}`,
      });

      const allocate = Effect.fn("TraceStore.allocate")(function* (
        id: SessionId,
        shares: typeof Shares.Encoded,
      ) {
        const valid = yield* Schema.decodeUnknownEffect(Shares)(shares);
        yield* Effect.gen(function* () {
          const stored = yield* get(id);
          yield* Option.match(Option.fromNullOr(stored.parentId), {
            onNone: () => Effect.void,
            onSome: (parentId) => Effect.fail(new SubagentNotSplit({ id, parentId })),
          });
          yield* sql`delete from allocations where session_id = ${id}`;
          const rows = Array.map(valid, ({ share, taskId }) => ({ sessionId: id, share, taskId }));
          if (Array.isReadonlyArrayNonEmpty(rows)) yield* insertAllocations(rows);
        }).pipe(sql.withTransaction);
      });

      const sessionLinks = SqlSchema.findAll({
        Request: Schema.Void,
        Result: UsageSessionRow,
        execute: () =>
          sql`select id, task_id, parent_id, purpose, agent, started_at, ended_at from sessions order by stored_at, id`,
      });
      const storedCalls = SqlSchema.findAll({
        Request: Schema.Void,
        Result: UsageCallRow,
        execute: () => sql`select * from usage_calls order by session_id, at, call_key`,
      });
      const storedAllocations = SqlSchema.findAll({
        Request: Schema.Void,
        Result: AllocationRow,
        execute: () => sql`select * from allocations order by session_id, task_id`,
      });

      // One transaction, so a session imported meanwhile shows with its calls or not at all.
      const usage = Effect.all({
        allocations: storedAllocations(undefined),
        calls: storedCalls(undefined),
        sessions: sessionLinks(undefined),
      }).pipe(sql.withTransaction);

      const storedSnapshots = SqlSchema.findAll({
        Request: Schema.Void,
        Result: AllowanceSnapshot,
        execute: () =>
          sql`select * from allowance_snapshots order by observed_at, allowance_id, session_id`,
      })(undefined);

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
        addUsageCalls,
        allocate,
        allowanceSnapshots: storedSnapshots,
        get,
        notes: readNotes.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        put,
        resolveNote,
        usage,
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
