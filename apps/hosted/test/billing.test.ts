import { Stripe } from "stripe";
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "@effect/vitest";
import { Option, Array, Effect, Layer, Schema, Struct } from "effect";
import { HttpRouter } from "effect/http";
import { WebhookRoute } from "../src/http/billing.ts";
import { routesFor } from "../src/http/routes.ts";
import { TestClock } from "effect/testing";
import { WorkspaceId } from "@prddd/contract/hosted";
import subscription from "./fixtures/stripe/subscription.json" with { type: "json" };
import { HostedEnv } from "../src/env.ts";
import { BillingStripe } from "../src/billing/stripe.ts";
import { synchronize, verifyEvent } from "../src/billing/webhooks.ts";
import { PlanSettings, Plans, planOfWorkspace, type PlanSettingsShape } from "../src/plans.ts";

const workspace = Schema.decodeSync(WorkspaceId)(subscription.metadata.workspace_id);
const plans = Schema.decodeSync(Schema.fromJsonString(Plans))(env.PLANS);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const secret = "whsec_testfixture";
it.effect(
  "verified checkout, duplicate and delayed deliveries reconcile seats and cancellation",
  () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));
      yield* Effect.promise(() =>
        env.DB.prepare(
          "insert into workspaces(id,organization_id,kind,name,created_at) values(?,?,?,?,?)",
        )
          .bind(workspace, workspace, "team", "Team", "2026-01-01")
          .run(),
      );
      const privatePrd = env.DB.prepare(
        "select id,visibility,current_prd from documents where workspace_id=?",
      ).bind(workspace);
      yield* Effect.promise(() =>
        env.DB.prepare(
          "insert into documents(id,workspace_id,title,visibility,member_access,current_prd,created_by,created_at,updated_at) values('doc_billing00001',?,'Private','private','edit','rev_billing00001','owner','2026-01-01','2026-01-01')",
        )
          .bind(workspace)
          .run(),
      );
      const original = yield* Effect.promise(() => privatePrd.first());
      let latest = subscription;
      let reads = 0;
      const stripe = new Stripe("sk_test_fixture", {
        httpClient: Stripe.createFetchHttpClient(async () => {
          reads += 1;
          return Response.json(latest);
        }),
      });
      const services = Layer.mergeAll(
        HostedEnv.layer(env),
        Layer.succeed(PlanSettings, { billing: "managed", plans }),
        Layer.succeed(BillingStripe, { client: () => stripe, signingSecret: secret }),
      );
      const signed = Effect.fn("billing.test.signed")(function* (
        id: string,
        created: number,
        failed: boolean = false,
        subscriptionId: string = subscription.id,
      ) {
        const body = encode({
          object: "event",
          id,
          created,
          type: failed ? "invoice.payment_failed" : "checkout.session.completed",
          data: {
            object: failed
              ? {
                  id: "in_fixture",
                  parent: { subscription_details: { subscription: subscriptionId } },
                }
              : { subscription: subscriptionId },
          },
        });
        const header = yield* Effect.promise(() =>
          stripe.webhooks.generateTestHeaderStringAsync({
            payload: body,
            secret,
            cryptoProvider: Stripe.createSubtleCryptoProvider(),
          }),
        );
        const invalid = yield* Effect.tryPromise(() =>
          verifyEvent(stripe, body + " ", header, secret),
        ).pipe(Effect.flip);
        expect(invalid).toBeDefined();
        return yield* Effect.promise(() => verifyEvent(stripe, body, header, secret));
      });
      const first = yield* signed("evt_1", 100);
      yield* synchronize(first).pipe(Effect.provide(services));
      const active = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect([active.plan, active.status, active.limits.members]).toEqual(["team", "active", 5]);
      const firstReads = reads;
      yield* synchronize(first).pipe(Effect.provide(services));
      expect(reads).toBe(firstReads);
      latest = Struct.assign(subscription, { cancel_at_period_end: true });
      const cancel = yield* signed("evt_3", 300);
      yield* synchronize(cancel).pipe(Effect.provide(services));
      const canceling = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect(canceling.status).toBe("canceling");
      latest = subscription;
      const older = yield* signed("evt_2", 200);
      yield* synchronize(older).pipe(Effect.provide(services));
      const delayed = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect(delayed.status).toBe("canceling");
      latest = Struct.assign(subscription, { status: "past_due", latest_invoice: "in_fixture" });
      const unrelated = yield* signed("evt_unrelated_checkout", 350);
      yield* synchronize(unrelated).pipe(Effect.provide(services));
      const lateFailure = yield* signed("evt_late_failure", 500, true);
      yield* synchronize(lateFailure).pipe(Effect.provide(services));
      const firstFailure = yield* signed("evt_first_failure", 400, true);
      yield* synchronize(firstFailure).pipe(Effect.provide(services));
      yield* TestClock.setTime(500_000);
      const grace = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect([grace.status, grace.plan, grace.limits.members]).toEqual(["past_due", "team", 5]);
      const duringGrace = yield* Effect.promise(() => privatePrd.first());
      expect(duringGrace).toEqual(original);
      yield* TestClock.setTime((399 + plans.graceDays * 86400) * 1000);
      const justBefore = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect(justBefore.status).toBe("past_due");
      yield* TestClock.setTime((400 + plans.graceDays * 86400) * 1000);
      const expired = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect([expired.status, expired.plan, expired.limits]).toEqual([
        "canceled",
        "free",
        plans.free,
      ]);
      const afterGrace = yield* Effect.promise(() => privatePrd.first());
      expect(afterGrace).toEqual(original);
      latest = Struct.assign(subscription, {
        status: "past_due",
        latest_invoice: "in_new_delinquency",
      });
      const nextInvoice = yield* signed("evt_next_delinquency", 501);
      yield* synchronize(nextInvoice).pipe(Effect.provide(services));
      const renewed = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect(renewed.status).toBe("past_due");
      latest = Struct.assign(subscription, {
        status: "canceled",
        items: {
          data: [
            {
              ...Option.getOrThrow(Array.head(subscription.items.data)),
              price: { id: "price_retired" },
            },
          ],
        },
      });
      const ended = yield* signed("evt_ended", 550);
      yield* synchronize(ended).pipe(Effect.provide(services));
      latest = Struct.assign(subscription, { id: "sub_replacement" });
      const replacement = yield* signed("evt_replacement", 600, false, latest.id);
      yield* synchronize(replacement).pipe(Effect.provide(services));
      latest = Struct.assign(subscription, { status: "canceled" });
      const replay = yield* signed("evt_old_subscription", 700);
      yield* synchronize(replay).pipe(Effect.provide(services));
      const replaced = yield* planOfWorkspace(workspace).pipe(Effect.provide(services));
      expect([replaced.status, replaced.plan, replaced.limits.members]).toEqual([
        "active",
        "team",
        5,
      ]);
    }),
);

it.effect("webhook HTTP route verifies the complete signed body and billing-off hides it", () =>
  Effect.gen(function* () {
    const stripe = new Stripe("sk_test_fixture", {
      httpClient: Stripe.createFetchHttpClient(async () => {
        throw new Error("Unsupported events must never fetch Stripe");
      }),
    });
    const provider = Layer.succeed(BillingStripe, { client: () => stripe, signingSecret: secret });
    const server = (config: PlanSettingsShape) =>
      HttpRouter.toWebHandler(
        routesFor(WebhookRoute).pipe(
          Layer.provide(
            Layer.mergeAll(HostedEnv.layer(env), provider, Layer.succeed(PlanSettings, config)),
          ),
        ),
      );
    const managed = server({ billing: "managed", plans });
    const off = server({ billing: "off" });
    const body = encode({
      object: "event",
      id: "evt_unrelated",
      type: "customer.updated",
      created: 1,
      data: { object: {} },
    });
    const signature = yield* Effect.promise(() =>
      stripe.webhooks.generateTestHeaderStringAsync({
        payload: body,
        secret,
        cryptoProvider: Stripe.createSubtleCryptoProvider(),
      }),
    );
    const send = (host: typeof managed, payload: string, header: string) =>
      Effect.promise(() =>
        host.handler(
          new Request("https://hosted.test/api/billing/webhook", {
            method: "POST",
            body: payload,
            headers: { "stripe-signature": header },
          }),
        ),
      );
    const signed = yield* send(managed, body, signature);
    const tampered = yield* send(managed, body + " ", signature);
    const disabled = yield* send(off, body, signature);
    expect([signed.status, tampered.status, disabled.status]).toEqual([204, 400, 404]);
    yield* Effect.promise(() => managed.dispose());
    yield* Effect.promise(() => off.dispose());
  }),
);
