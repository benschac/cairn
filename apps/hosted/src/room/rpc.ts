import { Event } from "@prddd/contract";
import { EventId, RoomSnapshot } from "@prddd/contract/hosted";
import { Effect, ErrorReporter, Layer, Schema } from "effect";
import { FetchHttpClient, HttpServerRespondable, HttpServerResponse } from "effect/http";
import { Rpc, RpcClient, RpcClientError, RpcGroup, RpcSerialization } from "effect/rpc";

// The Worker's calls into a document's room (spec.hosted-launch.room, "Errors"): an `RpcGroup` the
// room serves from its `fetch` and the Worker calls over HTTP to the room's stub, so a refusal
// reaches the Worker's handler as its class. Only the Worker and the room use it, so it is declared
// here rather than in the contract, whose lint keeps `effect/rpc` out.

/** The `access_epoch` of the document that the Worker decided a write under. */
export const Epoch = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * A write decided under an `access_epoch` below the room's `min_epoch`: access changed after the
 * Worker decided. The Worker decides the request again, once, on fresh facts.
 */
export class StaleAuthorization
  extends Schema.Error<StaleAuthorization, { readonly brand: unique symbol }>("StaleAuthorization")(
    {
      code: Schema.tag("stale-authorization"),
      message: Schema.String,
    },
  )
  implements HttpServerRespondable.Respondable
{
  /** How the room refuses a socket request: the Worker reads it and decides again. */
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(StaleAuthorization)(this, { status: 409 });
  }

  override readonly [ErrorReporter.ignore] = true;
}

/** A progress event and its ID, the SHA-256 of its `events.jsonl` line. */
export const RoomEvent = Schema.Struct({ event: Event, id: EventId });
export type RoomEvent = typeof RoomEvent.Type;

/** Stores the events the room does not have yet, each with the next `seq`, and answers how many. */
export const AppendEvents = Rpc.make("appendEvents", {
  error: StaleAuthorization,
  payload: { epoch: Epoch, events: Schema.Array(RoomEvent) },
  success: Schema.Struct({ stored: Schema.Int }),
});

/** What the room holds now, for `GET /api/documents/:id/state`. */
export const ReadState = Rpc.make("state", { success: RoomSnapshot });

export const RoomRpcs = RpcGroup.make(AppendEvents, ReadState);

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
