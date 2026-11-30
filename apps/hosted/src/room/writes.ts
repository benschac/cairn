import { StaleAuthorization, type RoomMessage } from "@prddd/contract/hosted";
import { Context, DateTime, Effect, Layer, Option, Schema, Semaphore } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { Sockets } from "./sockets.ts";
import { RoomState, type RoomStateError } from "./store.ts";

// How the room accepts a write (spec.hosted-launch.room, "Writes" and "Idempotency"): one at a time,
// in one storage transaction, refused when it was decided under an epoch the room has moved past, and
// numbered by the room's own counter. What it broadcasts goes out once it is stored.

/** The `room_state` key of the count of accepted writes, the last `seq` given. */
const SEQ = "seq";

/** The `room_state` key of the lowest `access_epoch` a write may be decided under. */
export const MIN_EPOCH = "min_epoch";

/** A counter as `room_state` keeps it: a JSON integer. */
export const Counter = Schema.fromJsonString(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));

/** What a write did: its result, and the messages to broadcast once it is stored. */
export interface Accepted<A> {
  readonly messages: ReadonlyArray<RoomMessage>;
  readonly result: A;
}

/**
 * A write, given `next`: the next `seq`, taken from the counter each time it runs. A write takes one
 * for each message it broadcasts.
 */
export type Write<A, E, R> = (
  next: Effect.Effect<number, RoomStateError>,
) => Effect.Effect<Accepted<A>, E, R>;

const IdempotencyRow = Schema.Struct({
  at: Schema.String,
  clientId: Schema.NonEmptyString,
  result: Schema.String,
});

export class RoomWrites extends Context.Service<
  RoomWrites,
  {
    /** Persist the new authorization floor and refresh sockets in one serialized turn. */
    readonly advanceFloor: <A, E, R>(
      epoch: number,
      refresh: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | RoomStateError, R>;
    /** The last `seq` given, 0 before the first write. */
    readonly seq: Effect.Effect<number, RoomStateError>;
    /** Runs `write` as the room's next write, refused when `epoch` is below `min_epoch`. */
    readonly accept: <A, E, R>(
      epoch: number,
      write: Write<A, E, R>,
    ) => Effect.Effect<A, E | StaleAuthorization | RoomStateError, R>;
    /**
     * Runs `effect` in the room's next turn, refused like a write when `epoch` is below
     * `min_epoch`. It takes no `seq` and stores nothing: a socket opens this way, so a revocation
     * cannot pass between the check and the socket.
     */
    readonly guarded: <A, E, R>(
      epoch: number,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | StaleAuthorization | RoomStateError, R>;
    /**
     * `accept` for a write a client may retry. A `clientId` the room has a result for gets that
     * result back, and nothing is written or broadcast. Otherwise the result is stored with the
     * write, as `result` encodes it.
     */
    readonly acceptOnce: <A, I, E, R>(
      options: {
        readonly clientId: string;
        readonly epoch: number;
        readonly result: Schema.Codec<A, I>;
      },
      write: Write<A, E, R>,
    ) => Effect.Effect<A, E | StaleAuthorization | RoomStateError, R>;
  }
>()("@prddd/hosted/RoomWrites") {
  static readonly layer = Layer.effect(
    RoomWrites,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const state = yield* RoomState;
      const sockets = yield* Sockets;
      const lock = yield* Semaphore.make(1);

      const counter = (key: string) =>
        Effect.flatMap(
          state.get(key),
          Option.match({
            onNone: () => Effect.succeed(0),
            onSome: Schema.decodeEffect(Counter),
          }),
        );

      const next = Effect.gen(function* () {
        const seq = (yield* counter(SEQ)) + 1;
        const encoded = yield* Schema.encodeEffect(Counter)(seq);
        yield* state.set(SEQ, encoded);
        return seq;
      });

      const checked = (epoch: number) =>
        Effect.flatMap(counter(MIN_EPOCH), (floor) =>
          epoch < floor
            ? Effect.fail(
                new StaleAuthorization({
                  message: "Access to this document changed after the request was allowed.",
                }),
              )
            : Effect.void,
        );

      const findResult = SqlSchema.findOneOption({
        Request: IdempotencyRow.fields.clientId,
        Result: Schema.Struct({ result: Schema.String }),
        execute: (clientId) => sql`select result from idempotency where client_id = ${clientId}`,
      });

      const storeResult = SqlSchema.void({
        Request: IdempotencyRow,
        execute: (row) => sql`insert into idempotency ${sql.insert(row)}`,
      });

      /** One turn: `body` in a storage transaction, holding the lock, then its broadcasts in order. */
      const turn = <A, E, R>(body: Effect.Effect<Accepted<A>, E, R>) =>
        lock.withPermit(
          Effect.gen(function* () {
            const { messages, result } = yield* sql.withTransaction(body);
            yield* Effect.forEach(messages, sockets.broadcast, { discard: true });
            return result;
          }),
        );

      return RoomWrites.of({
        seq: counter(SEQ),
        advanceFloor: (epoch, refresh) =>
          lock.withPermit(
            Effect.gen(function* () {
              const floor = yield* counter(MIN_EPOCH);
              if (epoch > floor) {
                const encoded = yield* Schema.encodeEffect(Counter)(epoch);
                yield* state.set(MIN_EPOCH, encoded);
              }
              return yield* refresh;
            }),
          ),
        accept: (epoch, write) => turn(Effect.andThen(checked(epoch), write(next))),
        guarded: (epoch, effect) => lock.withPermit(Effect.andThen(checked(epoch), effect)),
        acceptOnce: ({ clientId, epoch, result }, write) => {
          const Stored = Schema.fromJsonString(result);
          return turn(
            Effect.flatMap(
              Effect.andThen(checked(epoch), findResult(clientId)),
              Option.match({
                onNone: () =>
                  Effect.gen(function* () {
                    const accepted = yield* write(next);
                    const now = yield* DateTime.now;
                    const encoded = yield* Schema.encodeEffect(Stored)(accepted.result);
                    yield* storeResult({ at: DateTime.formatIso(now), clientId, result: encoded });
                    return accepted;
                  }),
                onSome: (row) =>
                  Effect.map(Schema.decodeEffect(Stored)(row.result), (stored) => ({
                    messages: [],
                    result: stored,
                  })),
              }),
            ),
          );
        },
      });
    }),
  );
}
