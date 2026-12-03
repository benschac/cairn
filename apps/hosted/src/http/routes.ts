import { HostedApi, NotFound } from "@prddd/contract/hosted";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { BillingLive, WebhookRoute } from "./billing.ts";
import { FixtureBilling } from "../billing/fixture.ts";
import { BillingStripe } from "../billing/stripe.ts";
import { decodeDeployment } from "../config.ts";
import { HostedEnv } from "../env.ts";
import { BackupRoute } from "../backup.ts";
import { Auth, AuthenticationLive, AuthRoutes, CloudflareConfirmRoute } from "../auth.ts";
import { PlanSettings } from "../plans.ts";
import { Principals } from "../principal.ts";
import { ViewerAssetsRoute } from "./assets.ts";
import { NoStore } from "./caching.ts";
import { DecodeFailuresLive } from "./decode-failures.ts";
import { EntitlementsLive } from "./entitlements.ts";
import { RoomSocketLive } from "./live.ts";
import { MembersLive } from "./members.ts";
import { MeLive } from "./me.ts";
import { SignInLive } from "./sign-in.ts";
import { VisibilityLive } from "./visibility.ts";
import { PublicDocumentsLive, PublicRoutes } from "./public.ts";
import { DeviceRoutes } from "./device.ts";
import { ConnectionsLive } from "./connections.ts";
import { DocumentLinksLive } from "./links.ts";
import { DiscussionLive } from "./discussion.ts";
import { ApprovalsLive } from "./approvals.ts";
import { PlansLive } from "./plan.ts";
import { AgentsLive } from "./agents.ts";
import { DocumentsLive } from "./documents.ts";
import { RevisionsLive } from "./revisions.ts";
import { RoomStateLive } from "./state.ts";
import { WorkspacesLive } from "./workspaces.ts";

/** Any method on a path under `/api/` that no route claims: `NotFound`, in the error shape. */
export const UnknownApiRoute = HttpRouter.add(
  "*",
  "/api/*",
  Effect.fail(new NotFound({ message: "No such route." })),
);

/**
 * The Worker's routes around an `HttpApi` built with `HttpApiBuilder`: the catch-all under `/api/`, and
 * `no-store` on every response. Better Auth's handler and the viewer's static-asset fallback are plain
 * routes beside the API (see `Routes`).
 */
export const routesFor = <E, R>(api: Layer.Layer<never, E, R>) =>
  Layer.mergeAll(api, UnknownApiRoute, NoStore).pipe(
    Layer.provide(DecodeFailuresLive),
    Layer.provide(HttpServer.layerServices),
  );

/**
 * The hosted API's routes, Better Auth's under `/api/auth/` and the viewer's files for every other
 * `GET`. They need the bindings, the account settings and a `Mailer`, which `worker.ts` provides.
 */
export const RoutesWithBilling = routesFor(
  Layer.mergeAll(
    HttpApiBuilder.layer(HostedApi).pipe(
      Layer.provide(
        Layer.mergeAll(
          MeLive,
          MembersLive,
          BillingLive,
          SignInLive,
          WorkspacesLive,
          EntitlementsLive,
          RoomStateLive,
          RevisionsLive,
          DocumentsLive,
          AgentsLive,
          PlansLive,
          ApprovalsLive,
          DiscussionLive,
          ConnectionsLive,
          VisibilityLive,
          PublicDocumentsLive,
          DocumentLinksLive,
          RoomSocketLive,
        ),
      ),
      Layer.provide(Layer.merge(AuthenticationLive, Principals.layer)),
    ),
    AuthRoutes,
    CloudflareConfirmRoute,
    DeviceRoutes,
    BackupRoute,
    PublicRoutes.pipe(Layer.provide(Principals.layer)),
    WebhookRoute,
    ViewerAssetsRoute,
  ),
).pipe(Layer.provide(Layer.merge(Auth.layer, PlanSettings.layer)));

/** The payments provider `PRDDD_PAYMENTS` names: Stripe, or the fixture that calls no one. */
const BillingProvider = Layer.unwrap(
  Effect.gen(function* () {
    const bindings = yield* HostedEnv;
    const { payments } = yield* decodeDeployment(bindings);
    return payments === "fixture" ? FixtureBilling : BillingStripe.layer;
  }),
);

export const Routes = RoutesWithBilling.pipe(Layer.provide(BillingProvider));
