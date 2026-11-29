import { HostedApi } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Context, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { HostedEnv } from "../env.ts";
import { authorizeRead, loadFacts } from "../facts.ts";
import { Principals, currentPrincipal } from "../principal.ts";
import { withRoom } from "../room/rpc.ts";

/**
 * `GET /api/documents/:id/state`: what the document's room holds, which a client fetches each time
 * its socket opens (spec.hosted-launch.room, "Reconnecting"). Anyone `document.read` refuses gets
 * the `NotFound` a document that does not exist gets.
 */
export const RoomStateLive = HttpApiBuilder.group(HostedApi, "roomState", (handlers) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<D1Client.D1Client | HostedEnv | Principals>();
    // The services the handler uses, without the scope this layer is built in.
    const services = Context.pick(D1Client.D1Client, HostedEnv, Principals)(context);
    return handlers.handle("state", ({ params }) =>
      Effect.gen(function* () {
        const principal = yield* currentPrincipal;
        const { facts } = yield* loadFacts(principal, {
          document: params.id,
          thread: null,
          workspace: null,
        });
        yield* authorizeRead(facts, { _tag: "document.read" });
        const { ROOMS } = yield* HostedEnv;
        return yield* withRoom(ROOMS.getByName(params.id), (room) => room.state());
      }).pipe(Effect.provideContext(services)),
    );
  }),
);
