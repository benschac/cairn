import { Entitlements, Me, randomId } from "@prddd/contract/hosted";
import { expect, layer } from "@effect/vitest";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Array, Effect, Layer, Ref, Schema, String, Struct } from "effect";
import { Digest } from "effect/crypto";
import { HttpRouter } from "effect/http";

import { AccountSettings } from "../src/auth.ts";
import { FixtureBilling } from "../src/billing/fixture.ts";
import { HostedEnv } from "../src/env.ts";
import { ReportedFailures } from "../src/http/reported-failures.ts";
import { Routes, RoutesWithBilling } from "../src/http/routes.ts";
import { Mailer, type Mail } from "../src/mailer.ts";
import { PlanSettings } from "../src/plans.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      readonly MIGRATIONS: D1Migration[];
    }
  }
}

const origin = "https://hosted.test";
const outbox = Ref.makeUnsafe<ReadonlyArray<Mail>>([]);
const base = HostedEnv.layer(env);
const settings = AccountSettings.layer.pipe(Layer.provide(base));
const services = Layer.mergeAll(
  base,
  settings,
  PlanSettings.layer.pipe(Layer.provide(Layer.merge(base, settings))),
  Mailer.test(outbox),
  Digest.layerWebCrypto,
);
// The same routes as the Worker, with the fixture payments layer where Stripe would be.
const fixture = HttpRouter.toWebHandler(
  RoutesWithBilling.pipe(
    Layer.provide(FixtureBilling),
    Layer.provide(services),
    Layer.provide(ReportedFailures),
  ),
);
const signInWeb = HttpRouter.toWebHandler(
  Routes.pipe(Layer.provide(services), Layer.provide(ReportedFailures)),
);

const post = (handler: typeof fixture, path: string, body: unknown, cookie?: string) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      Effect.promise(() =>
        handler.handler(
          new Request(`${origin}${path}`, {
            body: text,
            headers: Struct.assign(
              { "content-type": "application/json", origin },
              cookie === undefined ? {} : { cookie },
            ),
            method: "POST",
          }),
        ),
      ),
    ),
  );

const signIn = Effect.fn("signIn")(function* () {
  const email = `fixture-${randomId("t")}@example.test`;
  yield* post(signInWeb, "/api/auth/sign-in/magic-link", { callbackURL: "/", email });
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  const link = yield* Effect.fromOption(
    Array.findFirst(
      String.split(mail.text, "\n"),
      String.startsWith(`${origin}/api/auth/magic-link/verify`),
    ),
  );
  const opened = yield* Effect.promise(() => signInWeb.handler(new Request(link)));
  const cookie = Array.join(
    Array.map(opened.headers.getSetCookie(), (each) => Array.headNonEmpty(String.split(each, ";"))),
    "; ",
  );
  const response = yield* Effect.promise(() =>
    signInWeb.handler(new Request(`${origin}/api/me`, { headers: { cookie } })),
  );
  const json = yield* Effect.promise(() => response.json());
  const me = yield* Schema.decodeUnknownEffect(Me)(json);
  const personal = yield* Effect.fromOption(Array.head(me.workspaces));
  return { cookie, workspaceId: personal.id };
});

layer(services)("fixture billing", (it) => {
  it.effect(
    "checkout puts the workspace on team with 5 seats at once, and the webhook is 404",
    () =>
      Effect.gen(function* () {
        yield* Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));
        const owner = yield* signIn();
        const billing = `/api/workspaces/${owner.workspaceId}/billing`;
        const checkout = yield* post(
          fixture,
          `${billing}/checkout`,
          { plan: "team", seats: 5 },
          owner.cookie,
        );
        expect(checkout.status).toBe(200);
        const checkoutBody = yield* Effect.promise(() => checkout.json());
        expect(checkoutBody).toEqual({
          url: `${origin}/settings/w/${owner.workspaceId}/billing`,
        });
        const portal = yield* post(fixture, `${billing}/portal`, {}, owner.cookie);
        const portalBody = yield* Effect.promise(() => portal.json());
        expect(portalBody).toEqual({
          url: `${origin}/settings/w/${owner.workspaceId}/billing`,
        });
        const entitled = yield* Effect.promise(() =>
          fixture.handler(
            new Request(`${origin}/api/workspaces/${owner.workspaceId}/entitlements`, {
              headers: { cookie: owner.cookie },
            }),
          ),
        );
        const entitledJson = yield* Effect.promise(() => entitled.json());
        const body = yield* Schema.decodeUnknownEffect(Entitlements)(entitledJson);
        expect([body.plan, body.limits.members]).toEqual(["team", 5]);
        const webhook = yield* post(fixture, "/api/billing/webhook", {});
        expect(webhook.status).toBe(404);
      }),
  );
});
