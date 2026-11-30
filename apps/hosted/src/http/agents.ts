import { D1Client } from "@effect/sql-d1";
import { HostedApi } from "@prddd/contract/hosted";
import { Context, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { createAgent, listAgents, revokeAgent } from "../agents.ts";
import { HostedEnv } from "../env.ts";
import { Principals } from "../principal.ts";
import { progress } from "./progress.ts";

export const AgentsLive = HttpApiBuilder.group(HostedApi, "agents", (handlers) =>
  Effect.gen(function* () {
    const ctx = yield* Effect.context<D1Client.D1Client | HostedEnv | Principals>();
    const run = Effect.provideContext(Context.pick(D1Client.D1Client, HostedEnv, Principals)(ctx));
    return handlers
      .handle("list", ({ params }) => listAgents(params.id).pipe(run))
      .handle("create", ({ params, payload }) =>
        createAgent(params.id, payload.name, payload.scope).pipe(run),
      )
      .handle("remove", ({ params }) => revokeAgent(params.id, params.agent).pipe(run))
      .handle("progress", ({ params, payload }) => progress(params.id, payload.events).pipe(run));
  }),
);
