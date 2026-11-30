import { D1Client } from "@effect/sql-d1";
import { HostedApi, NotFound, Forbidden } from "@prddd/contract/hosted";
import { Context, Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedEnv } from "../env.ts";
import { authorize, loadFacts } from "../facts.ts";
import { Principals, currentPrincipal } from "../principal.ts";
import { withRoom } from "../room/rpc.ts";
import { authorOf } from "./live.ts";

export const ApprovalsLive = HttpApiBuilder.group(HostedApi, "approvals", (handlers) =>
  Effect.gen(function* () {
    const ctx = yield* Effect.context<D1Client.D1Client | HostedEnv | Principals>();
    const run = Effect.provideContext(Context.pick(D1Client.D1Client, HostedEnv, Principals)(ctx));
    return handlers.handle("approve", ({ params, payload }) =>
      Effect.gen(function* () {
        const principal = yield* currentPrincipal;
        if (principal.kind === "agent")
          return yield* new Forbidden({ message: "Only a person can approve a gate." });
        const { facts, accessEpoch } = yield* loadFacts(principal, {
          document: params.id,
          workspace: null,
          thread: null,
        });
        yield* authorize(facts, { _tag: "gate.approve" });
        if (Option.isNone(accessEpoch))
          return yield* new NotFound({ message: "No such document." });
        const { ROOMS } = yield* HostedEnv;
        const author = yield* authorOf(principal);
        return yield* withRoom(ROOMS.getByName(params.id), (client) =>
          client.approveGate({
            task: params.task,
            clientId: payload.clientId,
            author,
            epoch: accessEpoch.value,
          }),
        );
      }).pipe(run),
    );
  }),
);
