import { createHash, randomUUID } from "node:crypto";
import {
  ConflictEvent,
  ConnectionJson,
  Manifest,
  Sha256Hex,
  TraceShared,
  isStatusEvent,
  type Connection,
} from "@prddd/contract";
import { appendEvent } from "@prddd/contract/js";
import {
  EventId,
  Forbidden,
  ProgressEventJson,
  SharedTrace,
  StaleRevision,
  Unauthenticated,
  type DocumentId,
  type GateApproval,
  type RevisionId,
  type RevisionKind,
  type RoomSnapshot,
} from "@prddd/contract/hosted";
import {
  Array,
  Console,
  DateTime,
  Effect,
  Equal,
  FileSystem,
  Option,
  Path,
  Predicate,
  Ref,
  Schedule,
  Schema,
  Stream,
  String,
  Struct,
} from "effect";
import { buildTrace } from "./api.ts";
import { replaceFile } from "./atomic-write.ts";
import { checkedConnectEntry, connectedRepo } from "./connect-files.ts";
import { credentialsFor, syncIdentity } from "./credentials.ts";
import { holdLock } from "./file-lock.ts";
import { checkDatabasePaths, checkedEntry } from "./operations/paths.ts";
import { apiFor, ConnectError } from "./hosted-client.ts";
import { storedNotes } from "./load-trace.ts";
import { TraceStore } from "./trace-store.ts";
import { loadEvents } from "./workspace.ts";

// `prd connect sync` (spec.hosted-launch.cairn-connect): documents, events, plan and approvals, in that
// order, between one repo's `.cairn/` and the hosted PRD that `connect.json` names.

/** UTF-8 that keeps a leading byte order mark, so a document's hash is of the bytes on disk. */
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** A document's text as stored, byte order mark and all, or none when there is no file. */
const readDocument = Effect.fn("connectSync.readDocument")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFile(file).pipe(
    Effect.map((bytes) => Option.some(utf8.decode(bytes))),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  );
});

/** Links `file` in at `target` when nothing is there, and answers whether it did. */
const linkWhereNothingIs = Effect.fn("connectSync.linkWhereNothingIs")(function* (
  file: string,
  target: string,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.link(file, target).pipe(
    Effect.as(true),
    Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.succeed(false)),
  );
});

/**
 * Replaces `target` with `contents` only while it still holds `expected` (none: no file), and
 * answers whether it did. The old file is first moved aside in one rename and compared there, so an
 * edit saved at any moment is either in what was moved, which then goes back, or in a file the
 * editor wrote after the move, which the new contents never replace: they are linked in only where
 * nothing is. An edit that reaches the moved file through a handle an editor kept open is kept as a
 * recovery copy beside the target, and so is the moved file when anything after the move fails.
 */
export const replaceIfUnchanged = Effect.fn("connectSync.replaceIfUnchanged")(function* (
  target: string,
  expected: Option.Option<string>,
  contents: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(target),
    prefix: ".write-",
  });
  const staged = path.join(directory, "next");
  const aside = path.join(directory, "previous");
  yield* fs.writeFileString(staged, contents);
  const moved = yield* fs.rename(target, aside).pipe(
    Effect.as(true),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
  );
  if (!moved) {
    if (Option.isSome(expected)) return false;
    return yield* linkWhereNothingIs(staged, target);
  }
  // The moved file is the same file, mode and all, so a recovery copy is a second link to it.
  const recover = Effect.gen(function* () {
    const kept = String.replace(
      /\.md$/u,
      `.unsynced-${String.slice(0, 8)(randomUUID())}.md`,
    )(target);
    yield* fs.link(aside, kept);
    yield* Console.log(`An edit made during the sync was kept in ${path.basename(kept)}.`);
  });
  const restore = Effect.flatMap(linkWhereNothingIs(aside, target), (back) =>
    back ? Effect.void : recover,
  );
  return yield* Effect.gen(function* () {
    const previous = yield* readDocument(aside);
    const info = yield* fs.stat(aside);
    yield* fs.chmod(staged, info.mode & 0o7777);
    if (!Equal.equals(previous, expected)) {
      yield* restore;
      return false;
    }
    const placed = yield* linkWhereNothingIs(staged, target);
    const after = yield* readDocument(aside);
    if (!placed || !Equal.equals(after, expected)) yield* recover;
    return placed;
  }).pipe(Effect.onError(() => Effect.orDie(restore)));
}, Effect.scoped);

type Mark = Connection["prd"];
const markOf = (body: { readonly id: RevisionId; readonly hash: Sha256Hex }): Mark => ({
  revision: body.id,
  hash: body.hash,
});

/** The room takes at most this many events in one request. */
const BATCH = 500;

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** A document changed on both sides. The local file is left as it was and the hosted copy is beside it. */
export class SyncConflict extends Schema.TaggedError<
  SyncConflict,
  { readonly brand: unique symbol }
>()("SyncConflict", {
  message: Schema.String,
}) {}

/** Another sync held the checkout's lock for as long as this one waits. */
export class SyncBusy extends Schema.TaggedError<SyncBusy, { readonly brand: unique symbol }>()(
  "SyncBusy",
  { message: Schema.String },
) {}

type Identity = Effect.Success<ReturnType<typeof syncIdentity>>;

/** A hosted client for one credential, whose refusals read as what to do about that credential. */
const clientFor = Effect.fn("connectSync.client")(function* (
  origin: string,
  identity: NonNullable<Identity>,
  address: string,
) {
  const api = yield* apiFor(origin, identity.token);
  const revoked =
    identity.kind === "agent"
      ? `This agent's credential was revoked. Run prd connect agent ${identity.name} again.`
      : `The hosted session was refused. Run prd connect ${address} to sign in again.`;
  const call = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchIf(Schema.is(Unauthenticated), () =>
        Effect.fail(new ConnectError({ message: revoked })),
      ),
      Effect.catchIf(Schema.is(Forbidden), (refused) =>
        Effect.fail(new ConnectError({ message: refused.message })),
      ),
    );
  return { api, call };
});
type Client = Effect.Success<ReturnType<typeof clientFor>>;

const fileOf = (kind: RevisionKind) => (kind === "prd" ? "prd.md" : "spec.md");
const hostedFileOf = (kind: RevisionKind) => (kind === "prd" ? "prd.hosted.md" : "spec.hosted.md");

/** A file's text, or none when there is no file. */
const readOptional = Effect.fn("connectSync.readOptional")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  );
});

const sameMark = (a: Mark | null, b: Mark | null) =>
  a === null || b === null ? a === b : a.revision === b.revision && a.hash === b.hash;

/**
 * One document's step. A file changed locally when its hash differs from `recorded`, and remotely when
 * the hosted current revision is not `recorded`'s. It answers the mark to record and, when both
 * changed, the conflict to report; no branch writes over local text that was never synced.
 */
const syncDocument = Effect.fn("connectSync.document")(function* (input: {
  readonly kind: RevisionKind;
  readonly directory: string;
  readonly documentId: DocumentId;
  readonly recorded: Option.Option<Mark>;
  readonly current: RevisionId | null;
  readonly reader: Client;
  readonly editor: Client;
  /** Whether `editor` is a person: an agent cannot save a revision. */
  readonly canSave: boolean;
}) {
  const { kind, directory, recorded, reader, editor } = input;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const file = path.join(directory, fileOf(kind));
  const conflictCopy = path.join(directory, hostedFileOf(kind));
  const params = { id: input.documentId };
  const read = (rev: RevisionId) =>
    reader.call(reader.api.revisions.read({ params: { id: input.documentId, rev } }));
  // A link could publish a file from outside the checkout.
  yield* checkedConnectEntry(file, "File");
  yield* checkedConnectEntry(conflictCopy, "File");
  const local = yield* readDocument(file);
  const localHash = Option.map(local, sha256);
  // A conflict copy that is still the hosted current text, with the local file edited after it was
  // written, is what the person merged against. Until then the conflict stands.
  const merged = yield* Effect.gen(function* () {
    if (input.current === null || Option.isNone(local)) return Option.none<Mark>();
    const copy = yield* readDocument(conflictCopy);
    if (Option.isNone(copy)) return Option.none<Mark>();
    const [mine, theirs] = yield* Effect.all([fs.stat(file), fs.stat(conflictCopy)]);
    const editedAfter = Option.getOrElse(
      Option.zipWith(mine.mtime, theirs.mtime, (a, b) => a.getTime() > b.getTime()),
      () => false,
    );
    if (!editedAfter) return Option.none<Mark>();
    const hosted = yield* read(input.current);
    return sha256(copy.value) === hosted.hash ? Option.some(markOf(hosted)) : Option.none<Mark>();
  });
  const base = Option.orElse(merged, () => recorded);
  const localChanged =
    Option.isSome(localHash) && !Option.exists(base, (mark) => mark.hash === localHash.value);
  const remoteChanged =
    input.current !== Option.getOrNull(Option.map(base, (mark) => mark.revision));
  const conflict = Effect.fn("connectSync.conflict")(function* (hosted: {
    readonly markdown: string;
  }) {
    yield* replaceFile(conflictCopy, hosted.markdown);
    const label = kind === "prd" ? "PRD" : "spec";
    const name = fileOf(kind);
    return {
      mark: recorded,
      conflict: Option.some(
        `Both .cairn/${name} and the hosted ${label} changed since the last sync. Merge them, then run prd connect sync.`,
      ),
      deferred: false,
    };
  });
  // Settled means both sides agree, so a conflict copy left from before is stale: a later edit
  // must not be taken for a merge against it.
  // `deferred` is a local edit the hosted side has not saved, which the plan must not carry.
  const settled = (mark: Option.Option<Mark>, deferred = false) =>
    Effect.as(
      fs
        .remove(conflictCopy)
        .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void)),
      { mark, conflict: Option.none<string>(), deferred },
    );
  if (Option.isSome(localHash) && localChanged && remoteChanged && input.current !== null) {
    const hosted = yield* read(input.current);
    // The same text on both sides, as after a sync that stopped before it recorded, is no conflict.
    return yield* Option.contains(localHash, hosted.hash)
      ? settled(Option.some(markOf(hosted)))
      : conflict(hosted);
  }
  if (localChanged && !input.canSave) {
    yield* Console.log(`.cairn/${fileOf(kind)} has edits that wait for a person's session.`);
    return { mark: recorded, conflict: Option.none<string>(), deferred: true };
  }
  if (localChanged && Option.isSome(local) && Option.isSome(localHash)) {
    const saved = yield* editor
      .call(
        editor.api.revisions.save({
          params,
          payload: {
            base: Option.getOrNull(Option.map(base, (mark) => mark.revision)),
            clientId: randomUUID(),
            kind,
            markdown: local.value,
          },
        }),
      )
      .pipe(
        Effect.asSome,
        Effect.catchIf(Schema.is(StaleRevision), () => Effect.succeedNone),
      );
    if (Option.isNone(saved)) {
      const view = yield* reader.call(reader.api.documents.read({ params }));
      const now = kind === "prd" ? view.current.prd : view.current.spec;
      return yield* now === null
        ? Effect.succeed({ mark: recorded, conflict: Option.none<string>(), deferred: true })
        : Effect.flatMap(read(now), conflict);
    }
    // The Worker gives sections their IDs, so what it stored can differ from what was sent. The
    // local file takes the stored text unless it was edited again during the save, and then the next
    // sync saves that edit on top of this revision.
    // An edit that is still in the file is not saved, so the plan waits for the next sync.
    const kept =
      saved.value.hash !== localHash.value
        ? yield* replaceIfUnchanged(file, local, saved.value.markdown)
        : yield* readDocument(file).pipe(
            Effect.map((now) => Equal.equals(now, local)),
            // A file that cannot be read now may not hold what was saved, but the save happened:
            // record it and hold the plan.
            Effect.catchTag("PlatformError", () => Effect.succeed(false)),
          );
    return yield* settled(Option.some(markOf(saved.value)), !kept);
  }
  if (remoteChanged && input.current !== null) {
    const hosted = yield* read(input.current);
    // An edit made since the file was read is kept, and the next sync finds both sides changed.
    const placed =
      Option.contains(localHash, hosted.hash) ||
      (yield* replaceIfUnchanged(file, local, hosted.markdown));
    if (!placed) return { mark: recorded, conflict: Option.none<string>(), deferred: true };
    return yield* settled(Option.some(markOf(hosted)));
  }
  return yield* settled(Option.isSome(merged) ? merged : recorded);
});

const decodeConflict = Schema.decodeOption(Schema.fromJsonString(ConflictEvent));

/** A conflict event stays on this machine: the room keeps status and usage events. */
const isConflictLine = (line: string) => Option.isSome(decodeConflict(line));

/**
 * The finished lines of `events.jsonl`, each with the SHA-256 of its bytes as its ID. A conflict
 * event is left out. A last line with
 * no newline that is not yet a whole event is still being written and waits for the next sync. An agent sends no `human:` event:
 * the Worker refuses an agent that claims a human actor.
 */
const localEvents = Effect.fn("connectSync.localEvents")(function* (
  root: string,
  file: string,
  asAgent: boolean,
) {
  // A link, symbolic or hard, could send another checkout's events to this PRD.
  yield* checkedEntry(root, ".cairn/events.jsonl", "File", true).pipe(
    Effect.catchDefect(() =>
      Effect.fail(
        new ConnectError({ message: ".cairn/events.jsonl must be a file of its own, not a link." }),
      ),
    ),
  );
  const read = yield* readOptional(file);
  const text = Option.getOrElse(read, () => "");
  const split = String.split(text, "\n");
  // A last line with no newline is sent once it is a whole event: appendEvent starts the next
  // event on a new line and leaves its bytes, so its ID does not change.
  const tail = Option.getOrElse(Array.last(split), () => "");
  const whole = Option.isSome(Schema.decodeOption(ProgressEventJson)(tail)) || isConflictLine(tail);
  const lines = Array.map(whole ? split : Array.dropRight(split, 1), (line) =>
    // A writer that ends lines with CRLF completes a tail without changing its ID.
    String.endsWith("\r")(line) ? String.slice(0, -1)(line) : line,
  );
  const events = yield* Effect.forEach(
    Array.filter(
      Array.map(lines, (content, index) => ({ content, line: index + 1 })),
      ({ content }) => String.isNonEmpty(String.trim(content)) && !isConflictLine(content),
    ),
    ({ content, line }) =>
      Schema.decodeEffect(ProgressEventJson)(content).pipe(
        Effect.map((event) => ({ id: EventId.make(sha256(content)), event })),
        Effect.mapError(
          () => new ConnectError({ message: `.cairn/events.jsonl line ${line} is not an event.` }),
        ),
      ),
  );
  return asAgent
    ? Array.filter(events, ({ event }) => !String.startsWith("human:")(event.actor))
    : events;
});

/** The `approvalsSeen` entry for an approval: a task is approved once at a given moment. */
const approvalKey = (approval: GateApproval) =>
  approval.task + "@" + DateTime.formatIso(approval.at);

/**
 * Appends a hosted approval to `events.jsonl` as `prd approve` would: `done` by the person who
 * approved, stamped now or just after the task's latest event, whichever is later.
 */
const appendApproval = Effect.fn("connectSync.appendApproval")(function* (
  file: string,
  approval: GateApproval,
  detail: string,
) {
  const events = yield* loadEvents;
  const actor = `human:${approval.by.name}` as const;
  // A sync that stopped after appending and before recording finds its own line: it was stamped
  // after the approval was made. A line stamped before it belongs to an earlier approval.
  const appended = Array.some(
    events,
    (event) =>
      isStatusEvent(event) &&
      event.taskId === approval.task &&
      event.actor === actor &&
      event.detail === detail &&
      DateTime.isGreaterThanOrEqualTo(event.ts, approval.at),
  );
  if (appended) return;
  const now = yield* DateTime.now;
  const ts = Array.reduce(
    Array.filter(events, (event) => event.taskId === approval.task),
    now,
    (latest, event) => DateTime.max(latest, DateTime.add(event.ts, { milliseconds: 1 })),
  );
  yield* Effect.try({
    try: () =>
      appendEvent(file, {
        actor,
        detail,
        status: "done",
        taskId: approval.task,
        ts: DateTime.formatIso(ts),
        v: 1,
      }),
    catch: () =>
      new ConnectError({ message: `Could not append the approval of ${approval.task}.` }),
  });
});

const encodeShared = Schema.encodeEffect(Schema.fromJsonString(SharedTrace));
const ManifestJson = Schema.fromJsonString(Manifest);

/**
 * The plan step: the trace with its private fields left out, uploaded with the manifest's hash and
 * source unless the room already holds a trace of the same hash.
 */
const syncPlan = Effect.fn("connectSync.plan")(function* (
  root: string,
  directory: string,
  documentId: DocumentId,
  state: RoomSnapshot,
  client: Client,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifestFile = path.join(directory, "manifest.json");
  if (!(yield* checkedConnectEntry(manifestFile, "File"))) return false;
  // The plan carries the notes in cairn.db: a link, symbolic or hard, could upload another
  // checkout's notes.
  yield* checkDatabasePaths(root).pipe(
    Effect.catchDefect(() =>
      Effect.fail(
        new ConnectError({
          message: "The notes database in .cairn/ must be files of their own, not links.",
        }),
      ),
    ),
  );
  const built = yield* buildTrace(storedNotes.pipe(Effect.provide(TraceStore.layer)));
  // Conflict events stay on this machine: a shared task carries its status events only.
  const local = built.trace();
  const encoded = yield* Schema.encodeEffect(TraceShared)(
    Struct.assign(local, {
      tasks: Array.map(local.tasks, (task) =>
        Struct.assign(task, { events: Array.filter(task.events, isStatusEvent) }),
      ),
    }),
  );
  const snapshot = yield* Schema.decodeUnknownEffect(SharedTrace)(encoded);
  const shared = yield* encodeShared(snapshot);
  const hash = sha256(shared);
  if (state.traceHash === hash) return false;
  // The record must describe the manifest the trace was built from: the bytes hashed must decode to
  // it. One replaced while the trace was read goes up with the next sync, which its change starts
  // under --watch.
  const bytes = yield* fs.readFile(manifestFile);
  const hashed = yield* Schema.decodeEffect(ManifestJson)(utf8.decode(bytes)).pipe(
    Effect.flatMap(Schema.encodeEffect(ManifestJson)),
    Effect.option,
  );
  const builtFrom = yield* Schema.encodeEffect(ManifestJson)(built.input.manifest);
  if (!Option.contains(hashed, builtFrom)) {
    yield* Console.log("The manifest changed while the plan was built; the next sync uploads it.");
    return false;
  }
  yield* client.call(
    client.api.plans.upload({
      params: { id: documentId },
      payload: {
        clientId: randomUUID(),
        manifestHash: Sha256Hex.make(sha256(bytes)),
        snapshot,
        source: Option.getOrNull(Option.fromUndefinedOr(built.input.manifest.source)),
      },
    }),
  );
  return true;
});

/**
 * One `prd connect sync`: documents, events, plan, approvals. Events, the plan and reads go with the
 * agent's token when there is one; a document is saved with the person's session when there is one.
 * A document changed on both sides fails the sync with `SyncConflict` after the other steps ran.
 */
export const syncOnce = Effect.fn("connect.sync")(function* () {
  const path = yield* Path.Path;
  const repo = yield* connectedRepo;
  const unconnected = new ConnectError({
    message: "Run prd connect <address> in this repository first.",
  });
  if (Option.isNone(repo.existing)) return yield* unconnected;
  // One sync at a time in a checkout: a manual one waits for the watcher's, and connect.json is read
  // only once the lock is held, so neither discards what the other recorded.
  yield* holdLock(path.join(repo.directory, "connect.lock"), {
    times: 600,
    spacing: Schedule.spaced("100 millis"),
  }).pipe(
    Effect.catchTag("FileAlreadyExists", () =>
      Effect.fail(
        new SyncBusy({ message: "Another prd connect sync is running in this checkout." }),
      ),
    ),
  );
  const { root, directory, file, existing } = yield* connectedRepo;
  if (Option.isNone(existing)) return yield* unconnected;
  const start = existing.value;
  const { origin, documentId, workspaceId } = start;
  const address = `${origin}/w/${workspaceId}/d/${documentId}`;
  const identity = yield* syncIdentity(origin, documentId);
  if (identity === null)
    return yield* new ConnectError({
      message: `No credential for ${origin}. Run prd connect ${address} to sign in.`,
    });
  const { session } = yield* credentialsFor(origin);
  const reader = yield* clientFor(origin, identity, address);
  const editor =
    session === null || identity.kind === "user"
      ? reader
      : yield* clientFor(origin, { kind: "user", token: session }, address);
  const params = { id: documentId };
  const connection = yield* Ref.make<Connection>(start);
  const record = Effect.fn("connectSync.record")(function* (change: (c: Connection) => Connection) {
    const next = yield* Ref.updateAndGet(connection, change);
    const text = yield* Schema.encodeEffect(ConnectionJson)(next);
    yield* replaceFile(file, text + "\n");
  });

  // 1. Documents
  const view = yield* reader.call(reader.api.documents.read({ params }));
  const common = {
    directory,
    documentId,
    reader,
    editor,
    canSave: session !== null || identity.kind === "user",
  };
  // Each document is recorded before the next is synced, so a failure in one keeps the other.
  const prd = yield* syncDocument({
    ...common,
    kind: "prd",
    recorded: Option.some(start.prd),
    current: view.current.prd,
  });
  const prdMark = Option.getOrElse(prd.mark, () => start.prd);
  if (!sameMark(prdMark, start.prd)) yield* record(Struct.assign({ prd: prdMark }));
  const spec = yield* syncDocument({
    ...common,
    kind: "spec",
    recorded: Option.fromNullOr(start.spec),
    current: view.current.spec,
  });
  const specMark = Option.getOrNull(spec.mark);
  if (!sameMark(specMark, start.spec)) yield* record(Struct.assign({ spec: specMark }));

  // 2. Events
  const eventsFile = path.join(directory, "events.jsonl");
  const events = yield* localEvents(root, eventsFile, identity.kind === "agent");
  const stored = yield* Effect.forEach(Array.chunksOf(events, BATCH), (batch) =>
    reader.call(reader.api.agents.progress({ params, payload: { events: batch } })),
  );
  const added = Array.reduce(stored, 0, (sum, answer) => sum + answer.stored);
  if (Array.isReadonlyArrayNonEmpty(events))
    yield* Console.log(`Sent ${Array.length(events)} events, ${added} new.`);

  // 3. Plan
  const state = yield* reader.call(reader.api.roomState.state({ params }));
  // The trace carries the documents' text, so a plan waits while an edit to them waits.
  if (prd.deferred || spec.deferred)
    yield* Console.log("The plan waits until the document edits are saved.");
  else if (Option.isSome(prd.conflict) || Option.isSome(spec.conflict))
    yield* Console.log("The plan waits until the documents are merged.");
  else if (yield* syncPlan(root, directory, documentId, state, reader))
    yield* Console.log("Uploaded the plan.");

  // 4. Approvals
  const seen = (yield* Ref.get(connection)).approvalsSeen;
  const fresh = Array.filter(state.approvals, (a) => !Array.contains(seen, approvalKey(a)));
  yield* Effect.forEach(fresh, (approval) =>
    Effect.gen(function* () {
      const listed = Array.findFirst(state.revisions, (r) => r.id === approval.inputs.prdRevision);
      const number = Option.isSome(listed)
        ? listed.value.number
        : (yield* reader.call(
            reader.api.revisions.read({
              params: { id: documentId, rev: approval.inputs.prdRevision },
            }),
          )).number;
      yield* appendApproval(
        eventsFile,
        approval,
        `approved in ${origin} against PRD revision ${number}`,
      );
      yield* record((c) =>
        Struct.assign(c, { approvalsSeen: Array.append(c.approvalsSeen, approvalKey(approval)) }),
      );
      yield* Console.log(`Recorded the approval of ${approval.task}.`);
    }),
  );

  const conflicts = Array.getSomes([prd.conflict, spec.conflict]);
  if (Array.isReadonlyArrayNonEmpty(conflicts))
    return yield* new SyncConflict({ message: Array.join(conflicts, "\n") });
  return yield* Ref.get(connection);
}, Effect.scoped);

/** What a sync writes itself, or what no step reads: a change to one starts no sync. */
const ignored = (name: string) =>
  name === "connect.json" ||
  name === "connect.lock" ||
  String.endsWith(".hosted.md")(name) ||
  String.startsWith(".write-")(name) ||
  String.startsWith("cairn.db")(name);

/**
 * `prd connect sync --watch`: a sync now and after each change to `.cairn/`, one second after the
 * last change of a burst. Each sync is scoped on its own; a conflict is printed and the watch goes on.
 */
export const syncWatch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { directory } = yield* connectedRepo;
  // Another sync holding the lock longer than one waits is waited for again, so the change that
  // started this one is not dropped.
  const once = Effect.scoped(syncOnce()).pipe(
    Effect.retry({ while: (error) => Predicate.isTagged(error, "SyncBusy") }),
    Effect.catchTag("SyncConflict", (conflict) => Console.error(conflict.message)),
  );
  const changes = fs.watch(directory).pipe(
    Stream.filter((event) => !ignored(path.basename(event.path))),
    Stream.as(undefined),
  );
  yield* Stream.merge(Stream.make(undefined), changes).pipe(
    Stream.debounce("1 second"),
    Stream.runForEach(() => once),
  );
});
