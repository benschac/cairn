import { EventJson, TaskId } from "@prddd/contract";
import { EventId, type RoomMessage, type StaleAuthorization } from "@prddd/contract/hosted";
import { Array, Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import type { RoomEvent } from "./rpc.ts";
import type { RoomStateError } from "./store.ts";
import { RoomWrites } from "./writes.ts";

// Progress events in the room (spec.hosted-launch.room, "Idempotency"): keyed by their `EventId`,
// so an agent that sends the same events again after a dropped socket stores each of them once.

/** An `events` row: the event's JSON in `body`, and the fields a query reads beside it. */
const EventRow = Schema.Struct({
  actor: Schema.String,
  at: Schema.String,
  body: Schema.String,
  id: EventId,
  seq: Schema.Int,
  taskId: TaskId,
});

export class RoomEvents extends Context.Service<
  RoomEvents,
  {
    /**
     * Stores each event the room does not have, in order, with the next `seq`, broadcasts each one
     * stored, and answers how many were stored. An event the room has, or that came earlier in the
     * same call, is skipped.
     */
    readonly append: (
      epoch: number,
      events: ReadonlyArray<RoomEvent>,
    ) => Effect.Effect<number, StaleAuthorization | RoomStateError>;
  }
>()("@prddd/hosted/RoomEvents") {
  static readonly layer = Layer.effect(
    RoomEvents,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const writes = yield* RoomWrites;

      const find = SqlSchema.findOneOption({
        Request: EventId,
        Result: Schema.Struct({ id: EventId }),
        execute: (id) => sql`select id from events where id = ${id}`,
      });

      const insert = SqlSchema.void({
        Request: EventRow,
        execute: (row) => sql`insert into events ${sql.insert(row)} on conflict (id) do nothing`,
      });

      return RoomEvents.of({
        append: (epoch, events) =>
          writes.accept(epoch, (next) =>
            Effect.gen(function* () {
              // One at a time: each event is looked up after the one before it is stored, so a repeat
              // within the call is found.
              const messages = yield* Effect.forEach(events, ({ event, id }) =>
                Effect.flatMap(
                  find(id),
                  Option.match({
                    onNone: () =>
                      Effect.gen(function* () {
                        const seq = yield* next;
                        const body = yield* Schema.encodeEffect(EventJson)(event);
                        yield* insert({
                          actor: event.kind === "usage" ? "orchestrator" : event.actor,
                          at: DateTime.formatIso(event.ts),
                          body,
                          id,
                          seq,
                          taskId: event.taskId,
                        });
                        return Option.some<RoomMessage>({ event, id, seq, type: "event" });
                      }),
                    onSome: () => Effect.succeedNone,
                  }),
                ),
              );
              const stored = Array.getSomes(messages);
              return { messages: stored, result: Array.length(stored) };
            }),
          ),
      });
    }),
  );
}
