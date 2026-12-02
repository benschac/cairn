import { DocumentView, Revision, RoomMessage } from "@prddd/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Array, Duration, Number, Schema } from "effect";

// THE LIVE ROOM (spec.hosted-launch.workspace-screens, spec.hosted-launch.room)
//
// What the hosted build holds for the room socket of the document that is open, and every fact
// about it, in one place: `HostedModel.live` is one field and `HostedMessage.Live` one case, so the
// screens that come after this one add their own beside them without editing these.

/** The room's counter of accepted writes. */
const Seq = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * What `GET /api/documents/:id/state` says that the viewer reads: the room's `seq` and the current
 * revision of each kind. The route also returns the threads, the trace hash and the latest
 * approvals (`spec.hosted-launch.room`); a screen that reads those adds its own fields here.
 */
export const RoomState = Schema.Struct({
  revisions: Schema.Array(Revision),
  seq: Seq,
});
export type RoomState = typeof RoomState.Type;

/**
 * The room's socket for one document, and what the viewer has taken from it. `connection` numbers
 * the socket: a reconnect is the next number, which makes the subscription open a new socket.
 */
export const Live = UiSchema.TaggedEnum({
  /** No document is open, or none that has a room. */
  Idle: {},
  /** The room said the person no longer has access to the document. */
  Revoked: { document: Schema.String },
  Watching: {
    /** Which socket this is, from 0, for a document. */
    connection: Schema.Int,
    document: Schema.String,
    /** Closes since the last open, which the wait before the next try grows with. */
    failures: Schema.Int,
    isOpen: Schema.Boolean,
    /** The room closed the socket for good: no sign-in, no access, or the document is private. */
    isStopped: Schema.Boolean,
    /** The newest revision of each kind that the room has told the viewer of. */
    latest: Schema.Array(Schema.toType(Revision)),
    /** The `seq` of the newest message applied; a message at or below it is one the viewer has. */
    maybeSeq: Schema.Option(Schema.Int),
  },
});
export type Live = typeof Live.Type;

/** A hosted build with no room socket. */
export const NO_LIVE: Live = Live.Idle();

/** What happens at the room's socket, named as facts. */
export const LiveMessage = UiSchema.TaggedEnum({
  /** The wait before a new socket has passed. */
  ElapsedReconnect: { connection: Schema.Int, document: Schema.String },
  /** The socket closed, or never opened, with this code. */
  ClosedSocket: { code: Schema.Int, connection: Schema.Int, document: Schema.String },
  /** The socket opened. */
  OpenedSocket: { connection: Schema.Int, document: Schema.String },
  /** The room sent a message. */
  ReceivedRoomMessage: {
    connection: Schema.Int,
    document: Schema.String,
    message: Schema.toType(RoomMessage),
  },
  /** `GET /api/documents/:id`, asked again because someone saved a revision: the document, or why not. */
  SettledRefresh: {
    document: Schema.String,
    result: Schema.Result(Schema.toType(DocumentView), Schema.String),
  },
  /** `GET /api/documents/:id/state`, asked when the socket opened: what the room holds, or why not. */
  SettledLoadState: {
    document: Schema.String,
    result: Schema.Result(Schema.toType(RoomState), Schema.String),
  },
});
export type LiveMessage = typeof LiveMessage.Type;

/** The code the room closes a socket with when the PRD is made private. */
export const MADE_PRIVATE = 4410;

/** The codes the room closes a socket with for good: the session ended, access went, the PRD is private. */
const FINAL_CODES: ReadonlyArray<number> = [4401, 4403, MADE_PRIVATE];

/** Whether a close ends the document's live updates, so that no new socket is tried. */
export const isFinalClose = (code: number): boolean => Array.contains(FINAL_CODES, code);

const FIRST_WAIT = Duration.seconds(1);
const LONGEST_WAIT = Duration.seconds(30);

/** The doublings after which a wait is past the longest one, so a count of closes never grows a power without end. */
const MOST_DOUBLINGS = 5;

/** How long to wait before the next socket after `failures` closes: 1 second, doubling, up to 30. */
export const waitAfter = (failures: number): Duration.Duration =>
  Duration.min(
    LONGEST_WAIT,
    Duration.times(
      FIRST_WAIT,
      2 ** Number.clamp(failures - 1, { maximum: MOST_DOUBLINGS, minimum: 0 }),
    ),
  );
