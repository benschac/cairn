import { decide } from "@prddd/core/policy";
import { HostedApi, NotFound } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Context, Effect, Equal, Struct } from "effect";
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
        const check = loadFacts(principal, {
          document: params.id,
          thread: null,
          workspace: null,
        });
        const { facts, accessEpoch } = yield* check;
        yield* authorizeRead(facts, { _tag: "document.read" });
        const { ROOMS } = yield* HostedEnv;
        const history = decide(facts, { _tag: "document.history" }).allowed;
        const state = yield* withRoom(ROOMS.getByName(params.id), (room) =>
          history ? room.stateWithHistory() : room.state(),
        );
        const confirmed = yield* check;
        if (!Equal.equals(confirmed.accessEpoch, accessEpoch))
          return yield* new NotFound({ message: "Not found." });
        yield* authorizeRead(confirmed.facts, { _tag: "document.read" });
        return decide(confirmed.facts, { _tag: "document.history" }).allowed
          ? state
          : Struct.assign(state, { revisions: [], approvals: [] });
      }).pipe(Effect.provideContext(services)),
    );
  }),
);
