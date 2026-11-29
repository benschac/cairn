import { PrdSectionId } from "@prddd/contract";
import { Access, Principal, RoomMessage, atLeast } from "@prddd/contract/hosted";
import {
  Array,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  String,
  Struct,
} from "effect";

import { Epoch } from "./rpc.ts";

// The room's live sockets (spec.hosted-launch.room, "Live updates"), accepted with the hibernation
// API so a room with open sockets and nothing to do is evicted and woken again by the next message.

/** The longest name a socket keeps, in UTF-16 code units. */
const MAX_NAME_LENGTH = 120;

/** The longest section ID a socket keeps; a longer reading is ignored. */
const MAX_SECTION_LENGTH = 256;

/**
 * A section a socket may say it reads. Its bound and the name's keep an attachment well under the
 * 2,048 bytes a hibernatable socket may hold.
 */
const Section = PrdSectionId.check(Schema.isMaxLength(MAX_SECTION_LENGTH));

/**
 * What the room keeps of each socket, in the socket's attachment so it survives hibernation: who
 * opened it, their access, whether they read only what the public may, when their session ends and
 * the section they are reading.
 */
export const SocketAttachment = Schema.Struct({
  access: Access,
  author: Schema.Struct({
    name: Schema.String.check(Schema.isMaxLength(MAX_NAME_LENGTH)),
    principal: Principal,
  }),
  /** When the session ends; `null` for an agent or an anonymous reader, who have none. */
  expiresAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  /**
   * Whether the reader's access comes from the public floor alone, as an anonymous reader's does
   * and as a signed-in person's does on a public PRD they are no member of and hold no grant on.
   */
  publicOnly: Schema.Boolean,
  section: Schema.NullOr(Section),
});
export type SocketAttachment = typeof SocketAttachment.Type;

/** The attachment as the text a socket keeps. */
export const SocketAttachmentJson = Schema.fromJsonString(SocketAttachment);

/** `name` cut to what an attachment keeps, at a code point, so no surrogate is split. */
export const socketNameOf = (name: string): string => {
  const points = Array.fromIterable(name);
  // Where each code point ends, in code units.
  const ends = Array.drop(
    Array.scan(points, 0, (total, point) => total + String.length(point)),
    1,
  );
  const fitting = Array.length(Array.takeWhile(ends, (end) => end <= MAX_NAME_LENGTH));
  return Array.join(Array.take(points, fitting), "");
};

/**
 * The Worker's request for a socket: the attachment, and the document's `access_epoch` it decided
 * under, which the room refuses like a write's when it is below `min_epoch`.
 */
export const SocketRequestJson = Schema.fromJsonString(
  Schema.Struct({ attachment: SocketAttachment, epoch: Epoch }),
);

/**
 * The header of the Worker's request to the room that asks for a socket, holding a
 * `SocketRequestJson`. Only the Worker reaches a room's `fetch`, and it builds that request itself.
 */
export const SOCKET_HEADER = "x-prddd-socket";

/** The close code for a socket whose session has ended. */
const SESSION_ENDED = 4401;

/** The close code for a socket whose attachment does not decode: a defect, never a person's doing. */
const INTERNAL_ERROR = 1011;

const encodeAttachment = Schema.encodeEffect(SocketAttachmentJson);
const decodeAttachment = Schema.decodeUnknownOption(SocketAttachmentJson);
const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(RoomMessage));
/** A client's frame: the section its window reads. One past the bound is not decoded. */
const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ reading: Section })),
);

/** The kinds a public-only reader never gets: an event's `actor` and `detail` and an approver are not public. */
const PRIVATE_KINDS: ReadonlyArray<RoomMessage["type"]> = ["approval", "event", "reading"];

/** Whether a socket sends and receives presence: at least `comment` access, never public-only. */
const isPresent = (attachment: SocketAttachment) =>
  atLeast(attachment.access, "comment") && !attachment.publicOnly;

/** Whether `message` goes to the socket that `attachment` describes. */
const isVisibleTo = (attachment: SocketAttachment, message: RoomMessage) =>
  message.type === "reading"
    ? isPresent(attachment)
    : !attachment.publicOnly || !Array.contains(PRIVATE_KINDS, message.type);

const hasEnded = (attachment: SocketAttachment, now: DateTime.Utc) =>
  Option.exists(Option.fromNullOr(attachment.expiresAt), (end) =>
    DateTime.isLessThanOrEqualTo(end, now),
  );

/** A socket that is open, with what the room keeps of it. */
interface Open {
  readonly attachment: SocketAttachment;
  readonly socket: WebSocket;
}

// A socket's `send` and `close` throw once it is closing; the room has nothing to do about that.
const send = (socket: WebSocket, frame: string) =>
  Effect.ignore(Effect.try(() => socket.send(frame)));
const close = (socket: WebSocket, code: number, reason: string) =>
  Effect.ignore(Effect.try(() => socket.close(code, reason)));

/** The room's open sockets: accepting them, telling them what changed, and their presence. */
export class Sockets extends Context.Service<
  Sockets,
  {
    /** Accepts a socket that `attachment` describes and answers the upgrade with its other end. */
    readonly accept: (attachment: SocketAttachment) => Effect.Effect<Response>;
    /**
     * Sends `message` to every socket it is visible to. A socket whose session has ended is closed
     * with code 4401 instead.
     */
    readonly broadcast: (message: RoomMessage) => Effect.Effect<void>;
    /** Handles a frame from `socket`: a reading from someone who may share presence. */
    readonly received: (socket: WebSocket, frame: string | ArrayBuffer) => Effect.Effect<void>;
    /** Tells the others that `socket` closed. */
    readonly closed: (socket: WebSocket) => Effect.Effect<void>;
  }
>()("@prddd/hosted/Sockets") {
  static readonly layer = (ctx: DurableObjectState) =>
    Layer.sync(Sockets, () => {
      /** The open sockets with an attachment that decodes; one that does not is closed. */
      const open = Effect.gen(function* () {
        const found = Array.map(ctx.getWebSockets(), (socket) => ({
          attachment: decodeAttachment(socket.deserializeAttachment()),
          socket,
        }));
        yield* Effect.forEach(
          Array.filter(found, ({ attachment }) => Option.isNone(attachment)),
          ({ socket }) => close(socket, INTERNAL_ERROR, "This socket cannot be read."),
          { discard: true },
        );
        return Array.getSomes(
          Array.map(found, ({ attachment, socket }) =>
            Option.map(attachment, (each): Open => ({ attachment: each, socket })),
          ),
        );
      });

      /** The open sockets but `except`. */
      const openBut = (except: Option.Option<WebSocket>) =>
        Effect.map(open, (sockets) =>
          Array.filter(
            sockets,
            ({ socket }) => !Option.exists(except, (skipped) => skipped === socket),
          ),
        );

      /** Sends `message` to each open socket but `except`, closing any whose session ended. */
      const sendAll = (message: RoomMessage, except: Option.Option<WebSocket>) =>
        Effect.gen(function* () {
          const frame = yield* encodeMessage(message).pipe(Effect.orDie);
          const now = yield* DateTime.now;
          const sockets = yield* openBut(except);
          yield* Effect.forEach(
            sockets,
            ({ attachment, socket }) =>
              hasEnded(attachment, now)
                ? close(socket, SESSION_ENDED, "Your session ended.")
                : isVisibleTo(attachment, message)
                  ? send(socket, frame)
                  : Effect.void,
            { discard: true },
          );
        });

      /** Who is reading what, sent to everyone who shares presence, leaving out `except`. */
      const sendReading = (except: Option.Option<WebSocket>) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const sockets = yield* openBut(except);
          const participants = Array.map(
            Array.filter(
              sockets,
              ({ attachment }) => isPresent(attachment) && !hasEnded(attachment, now),
            ),
            ({ attachment }) => ({ name: attachment.author.name, section: attachment.section }),
          );
          yield* sendAll({ participants, type: "reading" }, except);
        });

      return Sockets.of({
        accept: Effect.fn("Sockets.accept")(function* (attachment) {
          const { 0: client, 1: server } = new WebSocketPair();
          const encoded = yield* encodeAttachment(attachment).pipe(Effect.orDie);
          ctx.acceptWebSocket(server);
          server.serializeAttachment(encoded);
          if (isPresent(attachment)) yield* sendReading(Option.none());
          return new Response(null, { status: 101, webSocket: client });
        }),
        broadcast: (message) => sendAll(message, Option.none()),
        received: Effect.fn("Sockets.received")(function* (socket, frame) {
          const reading = Option.flatMap(
            Option.liftPredicate(frame, Predicate.isString),
            decodeFrame,
          );
          const attachment = Option.filter(
            decodeAttachment(socket.deserializeAttachment()),
            isPresent,
          );
          yield* Option.match(Option.all({ attachment, reading }), {
            onNone: () => Effect.void,
            onSome: ({ attachment: kept, reading: { reading: section } }) =>
              Effect.gen(function* () {
                const encoded = yield* encodeAttachment(Struct.assign(kept, { section })).pipe(
                  Effect.orDie,
                );
                socket.serializeAttachment(encoded);
                yield* sendReading(Option.none());
              }),
          });
        }),
        closed: (socket) => sendReading(Option.some(socket)),
      });
    });
}
