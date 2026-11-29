import { HostedApi } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Context, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { AccountSettings } from "../auth.ts";
import { entitlementsOf } from "../entitlements.ts";
import { authorizeRead, loadFacts } from "../facts.ts";
import { PlanSettings } from "../plans.ts";
import { Principals, currentPrincipal } from "../principal.ts";

/**
 * `GET /api/workspaces/:id/entitlements`: the workspace's plan, limits, usage and what is over, for
 * its members, so the screens explain a limit before anyone tries the action. Anyone else gets the
 * `NotFound` a workspace that does not exist gets.
 */
export const EntitlementsLive = HttpApiBuilder.group(HostedApi, "entitlements", (handlers) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<
      D1Client.D1Client | AccountSettings | PlanSettings | Principals
    >();
    // The services the handler uses, without the scope this layer is built in.
    const services = Context.pick(
      D1Client.D1Client,
      AccountSettings,
      PlanSettings,
      Principals,
    )(context);
    return handlers.handle("entitlements", ({ params }) =>
      Effect.gen(function* () {
        const principal = yield* currentPrincipal;
        const { facts } = yield* loadFacts(principal, {
          document: null,
          thread: null,
          workspace: params.id,
        });
        yield* authorizeRead(facts, { _tag: "workspace.read" });
        return yield* entitlementsOf(params.id);
      }).pipe(Effect.provideContext(services)),
    );
  }),
);
