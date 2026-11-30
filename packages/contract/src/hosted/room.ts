import { Schema, Struct } from "effect";

import { PrdSectionId } from "../ids.ts";
import { StatusEvent, UsageEvent } from "../events.ts";
import { Sha256Hex } from "../judgments.ts";
import { Access } from "./access.ts";
import { EventId } from "./ids.ts";
import { GateApproval } from "./plan.ts";
import { Revision } from "./revision.ts";
import { ThreadView } from "./discussion.ts";

const Seq = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What the room sends a client over its WebSocket. Every write goes over HTTP. */
/** The hosted principal is carried by usage reports as well as status changes. The
 * default decodes earlier room records; the Worker stamps every new event. */
export const ProgressEvent = Schema.Union([
  StatusEvent,
  UsageEvent.mapFields(Struct.assign({ actor: StatusEvent.fields.actor }), {
    unsafePreserveChecks: true,
  }),
]);
export const ProgressEventJson = Schema.fromJsonString(ProgressEvent);

export const RoomMessage = Schema.Union([
  Schema.Struct({ revision: Revision, seq: Seq, type: Schema.Literal("revision") }),
  Schema.Struct({ seq: Seq, thread: ThreadView, type: Schema.Literal("thread") }),
  Schema.Struct({ hash: Sha256Hex, seq: Seq, type: Schema.Literal("trace") }),
  Schema.Struct({ event: ProgressEvent, id: EventId, seq: Seq, type: Schema.Literal("event") }),
  Schema.Struct({ approval: GateApproval, seq: Seq, type: Schema.Literal("approval") }),
  Schema.Struct({
    seq: Seq,
    type: Schema.Literal("visibility"),
    visibility: Schema.Literals(["private", "public"]),
  }),
  Schema.Struct({
    access: Schema.Union([Access, Schema.Literal("none")]),
    type: Schema.Literal("access"),
  }),
  Schema.Struct({
    participants: Schema.Array(
      Schema.Struct({ name: Schema.String, section: Schema.NullOr(PrdSectionId) }),
    ),
    type: Schema.Literal("reading"),
  }),
]);
export type RoomMessage = typeof RoomMessage.Type;

/**
 * What `GET /api/documents/:id/state` returns: what the room holds now. A client fetches it each
 * time its socket opens, replaces what it held, and then ignores every message whose `seq` is at or
 * below this one.
 */
export const RoomSnapshot = Schema.Struct({
  approvals: Schema.Array(GateApproval),
  revisions: Schema.Array(Revision),
  seq: Seq,
  threads: Schema.Array(ThreadView),
  traceHash: Schema.NullOr(Sha256Hex),
});
export type RoomSnapshot = typeof RoomSnapshot.Type;
