import { PlanRecord, PlanUpload, StoredPlan } from "@prddd/contract/hosted";
import { RevocationNotice } from "../revocation-target.ts";
import { Conflict, Forbidden, GateApproval, ProgressEvent } from "@prddd/contract/hosted";
import { Anchor, Comment, CommentEdit, StaleComment, ThreadView } from "@prddd/contract/hosted";
import { NoteId, TaskId } from "@prddd/contract";
import {
  Author,
  DocumentId,
  InvalidInput,
  NotFound,
  RestoreInput,
  Revision,
  RevisionBody,
  RevisionId,
  RevisionKind,
  SaveInput,
  StaleRevision,
  EventId,
  RoomSnapshot,
  StaleAuthorization,
} from "@prddd/contract/hosted";
import { Effect, Layer, Schema, Struct } from "effect";
import { FetchHttpClient } from "effect/http";
import { Rpc, RpcClient, RpcClientError, RpcGroup, RpcSerialization } from "effect/rpc";

// The Worker's calls into a document's room (spec.hosted-launch.room, "Errors"): an `RpcGroup` the
// room serves from its `fetch` and the Worker calls over HTTP to the room's stub, so a refusal
// reaches the Worker's handler as its class. Only the Worker and the room use it, so it is declared
// here rather than in the contract, whose lint keeps `effect/rpc` out.

/** The `access_epoch` of the document that the Worker decided a write under. */
export const Epoch = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** A progress event and its ID, the SHA-256 of its `events.jsonl` line. */
export const RoomEvent = Schema.Struct({ event: ProgressEvent, id: EventId });
export type RoomEvent = typeof RoomEvent.Type;

/** Stores the events the room does not have yet, each with the next `seq`, and answers how many. */
export const AppendEvents = Rpc.make("appendEvents", {
  error: StaleAuthorization,
  payload: { epoch: Epoch, events: Schema.Array(RoomEvent) },
  success: Schema.Struct({ stored: Schema.Int }),
});

/** What the room holds now, for `GET /api/documents/:id/state`. */
export const ReadState = Rpc.make("state", { success: RoomSnapshot });

const writer = { author: Author, documentId: DocumentId, epoch: Epoch };
const refusal = Schema.Union([InvalidInput, NotFound, StaleAuthorization, StaleRevision]);
export const RoomRpcs = RpcGroup.make(
  AppendEvents,
  ReadState,
  Rpc.make("refreshPublicIndex", { success: Schema.Void }),
  Rpc.make("documentHeads", {
    success: Schema.Struct({
      revisions: RoomSnapshot.fields.revisions,
      traceHash: RoomSnapshot.fields.traceHash,
    }),
  }),
  Rpc.make("stateWithHistory", { success: RoomSnapshot }),
  Rpc.make("discussionList", {
    payload: { history: Schema.Boolean },
    success: Schema.Array(ThreadView),
    error: NotFound,
  }),
  Rpc.make("discussionThread", {
    payload: { root: NoteId, history: Schema.Boolean },
    success: ThreadView,
    error: NotFound,
  }),
  Rpc.make("discussionComment", {
    payload: { note: NoteId, history: Schema.Boolean },
    success: Comment,
    error: NotFound,
  }),
  Rpc.make("discussionInsert", {
    payload: {
      ...writer,
      history: Schema.Boolean,
      root: Schema.optionalKey(NoteId),
      anchor: Schema.optionalKey(Anchor),
      body: Comment.fields.body,
      clientId: Schema.NonEmptyString,
    },
    success: Comment,
    error: Schema.Union([InvalidInput, NotFound, StaleAuthorization]),
  }),
  Rpc.make("discussionEdit", {
    payload: CommentEdit.pipe(Schema.fieldsAssign({ ...writer, note: NoteId })),
    success: Comment,
    error: Schema.Union([Forbidden, NotFound, StaleComment, StaleAuthorization]),
  }),
  Rpc.make("discussionStatus", {
    payload: { ...writer, root: NoteId, resolved: Schema.Boolean, history: Schema.Boolean },
    success: ThreadView,
    error: Schema.Union([Forbidden, NotFound, StaleAuthorization]),
  }),
  Rpc.make("approveGate", {
    payload: { task: TaskId, author: Author, epoch: Epoch, clientId: Schema.NonEmptyString },
    success: GateApproval,
    error: Schema.Union([Conflict, Forbidden, StaleAuthorization]),
  }),
  Rpc.make("uploadPlan", {
    payload: PlanUpload.pipe(Schema.fieldsAssign(writer)),
    success: PlanRecord,
    error: StaleAuthorization,
  }),
  Rpc.make("readPlan", { success: StoredPlan, error: NotFound }),
  Rpc.make("repairIndexes", { success: Schema.Void }),
  Rpc.make("save", {
    payload: SaveInput.pipe(
      Schema.fieldsAssign(
        Struct.assign(writer, { initialize: Schema.optionalKey(Schema.Boolean) }),
      ),
    ),
    success: RevisionBody,
    error: refusal,
  }),
  Rpc.make("restore", {
    payload: RestoreInput.pipe(Schema.fieldsAssign(writer)),
    success: RevisionBody,
    error: refusal,
  }),
  Rpc.make("listRevisions", { payload: { kind: RevisionKind }, success: Schema.Array(Revision) }),
  Rpc.make("readRevision", { payload: { id: RevisionId }, success: RevisionBody, error: NotFound }),
  Rpc.make("revoked", {
    payload: { document: DocumentId, epoch: Epoch, target: RevocationNotice },
    success: Schema.Void,
  }),
);

/** The URL the Worker's RPCs go to. Its host is never looked up: the stub's `fetch` takes them. */
const ROOM_RPC_URL = "https://room/rpc";

/** What the Worker holds of a room: its stub, whose `fetch` reaches the room's. */
export interface RoomStub {
  readonly fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const protocol = RpcClient.layerProtocolHttp({ url: ROOM_RPC_URL }).pipe(
  Layer.provide(Layer.merge(FetchHttpClient.layer, RpcSerialization.layerJson)),
);

const isClientError = Schema.is(RpcClientError.RpcClientError);

/** The client of a room's RPCs. */
export type RoomClient = RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof RoomRpcs>,
  RpcClientError.RpcClientError
>;

/**
 * Runs `use` with a client of the room behind `stub`. Its requests go through the stub's `fetch`,
 * and a transport failure is a defect: the room and the Worker are one deployment.
 */
export const withRoom = <A, E, R>(
  stub: RoomStub,
  use: (client: RoomClient) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(Effect.flatMap(RpcClient.make(RoomRpcs), use)).pipe(
    Effect.catchIf(isClientError, Effect.die),
    Effect.provide(protocol),
    Effect.provideService(FetchHttpClient.Fetch, (input, init) => stub.fetch(input, init)),
  );
