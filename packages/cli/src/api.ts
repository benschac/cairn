import { createHash } from "node:crypto";

import {
  type Config,
  type Event,
  type Manifest,
  type Note,
  type TaskStatus,
  Session,
  SessionId,
  Sha,
  Trace,
  isStatusEvent,
} from "@prddd/contract";
import { EventOrder } from "@prddd/core/event-order";
import type { Live } from "@prddd/core/schedule";
import { sessionOf } from "@prddd/core/session";
import { type TraceInput, traceOf } from "@prddd/core/trace";
import type { UsageInput } from "@prddd/core/trace-usage";
import {
  Array,
  Context,
  DateTime,
  Effect,
  ErrorReporter,
  Layer,
  Option,
  Record,
  Schema,
  Stream,
  String,
  Struct,
} from "effect";
import { HttpRouter, HttpServerRespondable, HttpServerResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Git } from "./git.ts";
import { loadInputWithNotes, storedNotes } from "./load-trace.ts";
import { TraceStore } from "./trace-store.ts";
import type { SqlError } from "effect/sql/SqlError";

/** The repository the patch routes read. A directory other than the server's own lets a test use a temporary repository. */
export class Repository extends Context.Service<Repository, { readonly directory: string }>()(
  "@prddd/cli/Repository",
) {
  /** The repository in `directory`, which defaults to the server's working directory. */
  static readonly layer = (directory = ".") =>
    Layer.succeed(Repository, Repository.of({ directory }));
}

/**
 * Git failed for a reason other than a revision it does not have: a `500` with git's message, which
 * the server reports, since the route did not expect it.
 */
export class GitFailed
  extends Schema.TaggedError<GitFailed, { readonly brand: unique symbol }>()("GitFailed", {
    exitCode: Schema.Int,
    stderr: Schema.String,
  })
  implements HttpServerRespondable.Respondable
{
  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.text(this.stderr, { status: 500 }));
  }
}

/**
 * Git does not have a revision the route was asked for: a `404` with git's message. The route owes
 * that answer, so the server does not report it.
 */
export class RevisionUnknown
  extends Schema.TaggedError<RevisionUnknown, { readonly brand: unique symbol }>()(
    "RevisionUnknown",
    { stderr: Schema.String },
  )
  implements HttpServerRespondable.Respondable
{
  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.text(this.stderr, { status: 404 }));
  }

  override readonly [ErrorReporter.ignore] = true;
}

/**
 * A path parameter that does not decode: a `400` that says what did not decode. The router's own
 * `400` for a `SchemaError` is still reported, so a route decodes its parameters through `paramsOf`.
 */
export class MalformedParams
  extends Schema.TaggedError<MalformedParams, { readonly brand: unique symbol }>()(
    "MalformedParams",
    { issue: Schema.String },
  )
  implements HttpServerRespondable.Respondable
{
  [HttpServerRespondable.symbol]() {
    return Effect.succeed(HttpServerResponse.text(this.issue, { status: 400 }));
  }

  override readonly [ErrorReporter.ignore] = true;
}

/** The route's parameters decoded through `schema`, failing with `MalformedParams`. */
const paramsOf = <
  A,
  I extends Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
  RD,
>(
  schema: Schema.ConstraintCodec<A, I, RD, unknown>,
) =>
  HttpRouter.schemaParams(schema).pipe(
    Effect.mapError((error) => new MalformedParams({ issue: error.message })),
  );

/** How git words a revision it does not have. */
const UNKNOWN_REVISION = /bad object|bad revision|unknown revision|not a valid object name/iu;

/**
 * Runs git with an argument list, never a shell, and returns its stdout. A non-zero exit fails with
 * git's stderr: `RevisionUnknown` when git does not have a revision, `GitFailed` otherwise.
 */
const git = Effect.fn("git")(function* (args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { directory } = yield* Repository;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make("git", args, { cwd: directory }));
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (exitCode === 0) {
        return stdout;
      }
      const message = String.trim(stderr);
      return Option.isSome(String.match(UNKNOWN_REVISION)(message))
        ? yield* new RevisionUnknown({ stderr: message })
        : yield* new GitFailed({ exitCode, stderr: message });
    }),
  );
});

const Commit = Schema.Struct({ sha: Sha });
const Range = Schema.Struct({ base: Sha, head: Sha });

/** A patch for a pair of SHAs never changes, so it is cached for good. */
const patch = (body: string) =>
  HttpServerResponse.text(body, {
    headers: { "cache-control": "max-age=31536000, immutable" },
  });

/**
 * `GET /api/commits/:sha` (see `spec.patch-routes`). The route only fails, and each failure renders
 * itself: a SHA that does not decode is `MalformedParams`, git's are `RevisionUnknown` and `GitFailed`.
 */
export const CommitRoute = HttpRouter.add("GET", "/api/commits/:sha", () =>
  paramsOf(Commit).pipe(
    Effect.flatMap(({ sha }) => git(["show", "--patch", sha])),
    Effect.map(patch),
  ),
);

/** `GET /api/diffs/:base/:head` (see `spec.patch-routes`), failing as `CommitRoute` does. */
export const DiffRoute = HttpRouter.add("GET", "/api/diffs/:base/:head", () =>
  paramsOf(Range).pipe(
    Effect.flatMap(({ base, head }) => git(["diff", "--patch", base, head])),
    Effect.map(patch),
  ),
);

/** Whether an `If-None-Match` header names `etag`: `*`, or a comma-separated list of tags, weak or strong. */
const matches = (header: string, etag: string): boolean =>
  Array.some(
    Array.map(String.split(",")(header), (tag) =>
      String.trim(String.replace(/^W\//u, "")(String.trim(tag))),
    ),
    (tag) => tag === "*" || tag === etag,
  );

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/**
 * The hash behind `/api/trace`'s `ETag`: the SHA-256, in hex, of the inputs the Trace is a function
 * of. It changes when any of them does.
 */
export const traceInputsHash = (input: TraceInput): string =>
  createHash("sha256")
    .update(
      encodeJson(
        Struct.assign(Struct.omit(input, ["rollup", "usage"]), {
          // The time only decides whether a billing period is open, and a period ends at midnight
          // UTC, so the hash follows the day: it changes when a period closes and no oftener.
          usage: Option.getOrUndefined(
            Option.map(Option.fromUndefinedOr(input.usage), (read) =>
              Struct.assign(Struct.omit(read, ["now"]), {
                day: DateTime.formatIso(DateTime.startOf(read.now, "day")),
              }),
            ),
          ),
        }),
      ),
    )
    .digest("hex");

/** What `cairn.db` holds that the trace's usage is built from. */
export interface StoredUsage {
  readonly allocations: UsageInput["allocations"];
  readonly calls: UsageInput["calls"];
  readonly sessions: UsageInput["sessions"];
  readonly snapshots: UsageInput["snapshots"];
}

/** The sessions, calls, allocations and allowance snapshots in the main checkout's `cairn.db`. */
export const storedUsage: Effect.Effect<StoredUsage, SqlError, TraceStore> = Effect.gen(
  function* () {
    const store = yield* TraceStore;
    const [{ allocations, calls, sessions }, snapshots] = yield* Effect.all([
      store.usage,
      store.allowanceSnapshots,
    ]);
    return { allocations, calls, sessions, snapshots };
  },
).pipe(
  // A row that does not decode is a defect here, as it is for a session: not a malformed request.
  Effect.catchTag("SchemaError", (error) => Effect.die(error)),
);

/** No stored usage: a Trace built without it has each task's billed cost and an unknown estimate. */
export const noStoredUsage: Effect.Effect<Option.Option<StoredUsage>> = Effect.succeedNone;

/** The statuses after which a task's branch no longer changes. */
const FINISHED: ReadonlyArray<TaskStatus> = ["done", "landed"];

/**
 * The tasks of `manifest` that have run and not finished: a `running` event, and a latest status
 * event, as `EventOrder` sorts them, that is neither `done` nor `landed`. The Trace derives
 * statuses through the task machine, which can ignore a later event; this reads every branch such
 * an event could leave running, and only chooses which branches git reads.
 */
const ranOf = (manifest: Manifest, events: ReadonlyArray<Event>) => {
  const ran = Record.filter(
    Array.groupBy(Array.filter(events, isStatusEvent), (event) => event.taskId),
    (group) =>
      Array.some(group, ({ status }) => status === "running") &&
      !Array.contains(FINISHED, Array.max(group, EventOrder).status),
  );
  return Array.filter(manifest.tasks, (task) => Record.has(ran, task.id));
};

/**
 * What git says for the schedule (see `spec.orchestrator-adapter.conflict-aware-running`): the base
 * branch's history, and the changed files and patch against the base branch of each task that has
 * run and not finished. A task whose branch git cannot diff keeps its planned files and has no patch.
 */
export const liveOf = Effect.fn("liveOf")(function* (input: {
  readonly config: Pick<Config, "conflicts">;
  readonly events: ReadonlyArray<Event>;
  readonly manifest: Manifest;
}) {
  const reader = yield* Git;
  const base = input.manifest.baseBranch;
  const [history, reads] = yield* Effect.all(
    [
      reader.history(base, input.config.conflicts.history),
      Effect.forEach(
        ranOf(input.manifest, input.events),
        (task) =>
          Effect.all([reader.changedFiles(task.branch, base), reader.patch(task.branch, base)], {
            concurrency: "unbounded",
          }).pipe(
            Effect.map(([files, diff]) => ({ diff, files, id: task.id })),
            Effect.option,
          ),
        { concurrency: 4 },
      ),
    ],
    { concurrency: "unbounded" },
  );
  const read = Array.getSomes(reads);
  return {
    changed: Record.fromIterableWith(read, ({ files, id }) => [id, files]),
    history,
    patches: Record.fromIterableWith(read, ({ diff, id }) => [id, diff]),
  } satisfies Live;
});

/**
 * Reads the Trace's inputs once, from the main checkout's `.cairn/` files, git and the notes
 * `notes` reads, with what `liveOf` reads of the running tasks, and gives back their hash and the Trace built from them. The route, the trace
 * stream and `prd status` all build through it. Both are computed only when a caller asks:
 * `hash` serializes the inputs the first time it runs and remembers the result, so `prd status`,
 * which never reads it, hashes nothing; `trace` runs only when a caller wants the Trace, so a
 * request the `ETag` answers, or a hash the stream has already emitted, builds none.
 * The caller chooses where notes come from: the server reads `cairn.db`, the stream a private copy
 * of it. `usage` is the stored usage the trace's cost and allowance are built from, none by
 * default; the catalog and subscriptions that price and place it come from the config. A note row that does not decode fails as `NoteUnreadable` when `notes` is
 * `storedNotes` or passed through `readableNotes`.
 */
export const buildTrace = <E, R, E2 = never, R2 = never>(
  notes: Effect.Effect<ReadonlyArray<Note>, E, R>,
  usage: Effect.Effect<Option.Option<StoredUsage>, E2, R2> = noStoredUsage,
) =>
  Effect.gen(function* () {
    const [loaded, stored, now] = yield* Effect.all([
      loadInputWithNotes(notes),
      usage,
      DateTime.now,
    ]);
    const withUsage = Option.match(stored, {
      onNone: () => loaded,
      onSome: (read) =>
        Struct.assign(loaded, {
          usage: Struct.assign(read, {
            catalog: loaded.config.routing.catalog,
            now,
            subscriptions: loaded.config.subscriptions,
          }),
        }),
    });
    const input = Struct.assign(withUsage, { live: yield* liveOf(loaded) });
    const hash = yield* Effect.cached(Effect.sync(() => traceInputsHash(input)));
    return { hash, input, trace: () => traceOf(input) };
  });

const encodeTrace = HttpServerResponse.schemaJson(Trace);

/**
 * `GET /api/trace` (see `spec.server`): the Trace as JSON with an `ETag` from `traceInputsHash`.
 * A request whose `If-None-Match` names that tag gets `304` without the Trace being built. A
 * `.cairn/` file or git that fails is a `500` the server reports, and so is a note row that does
 * not decode, whose `NoteUnreadable` is the body.
 */
export const TraceRoute = HttpRouter.add("GET", "/api/trace", (request) =>
  Effect.gen(function* () {
    const { hash, trace } = yield* buildTrace(storedNotes, Effect.asSome(storedUsage));
    const etag = `"${yield* hash}"`;
    const headers = { "cache-control": "no-cache", etag };
    const fresh = Option.exists(
      Option.fromUndefinedOr(request.headers["if-none-match"]),
      (header) => matches(header, etag),
    );
    return fresh
      ? HttpServerResponse.empty({ headers, status: 304 })
      : yield* encodeTrace(trace(), { headers });
  }),
);

const SessionParams = Schema.Struct({ id: SessionId });

const encodeSession = HttpServerResponse.schemaJson(Session);

/**
 * The stored session read by `sessionOf`, with the notes that hang off it. A note row that does not
 * decode fails as `NoteUnreadable`, the `500` the trace route answers with. A session row that
 * does not decode is a defect here: left a `SchemaError`, it would render as the `400` of a
 * malformed request.
 */
const sessionResponse = Effect.fn("sessionResponse")(function* (id: SessionId) {
  const store = yield* TraceStore;
  const [{ log, redactions, taskId }, notes] = yield* Effect.all([
    store.get(id).pipe(Effect.catchTag("SchemaError", (error) => Effect.die(error))),
    storedNotes,
  ]);
  const own = Array.filter(notes, (note) => note.session === id);
  return yield* encodeSession(sessionOf(log, { id, notes: own, redactions, taskId }));
});

/**
 * `GET /api/sessions/:id` (see `spec.server`): the `Session` as JSON. An id that is not a
 * `SessionId` is `MalformedParams` and never reaches the store, `SessionNotFound` renders its
 * `404`, a note row that does not decode is `NoteUnreadable`'s `500`, and a store that cannot
 * answer is a `500` the server reports.
 */
export const SessionRoute = HttpRouter.add("GET", "/api/sessions/:id", () =>
  paramsOf(SessionParams).pipe(Effect.flatMap(({ id }) => sessionResponse(id))),
);

export const ApiRoutes = Layer.mergeAll(CommitRoute, DiffRoute, TraceRoute, SessionRoute);
