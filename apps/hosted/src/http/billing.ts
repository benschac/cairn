import { Stripe } from "stripe";
import {
  HostedApi,
  InvalidInput,
  NotFound,
  randomId,
  type WorkspaceId,
} from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Array, Context, Effect, Option, String } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { HostedEnv } from "../env.ts";
import { AccountSettings } from "../auth.ts";
import { applyPlan } from "../billing/fixture.ts";
import { BillingStripe } from "../billing/stripe.ts";
import { synchronize, verifyEvent } from "../billing/webhooks.ts";
import { authorize, loadFacts } from "../facts.ts";
import { PlanSettings, type PlanSettingsShape } from "../plans.ts";
import { Principals, currentPrincipal } from "../principal.ts";

const managed = Effect.gen(function* () {
  const config = yield* PlanSettings;
  if (config.billing === "off")
    return yield* Effect.fail(new NotFound({ message: "No such route." }));
  return config.plans;
});
const owner = Effect.fn("billing.owner")(function* (workspace: WorkspaceId) {
  const plans = yield* managed;
  const principal = yield* currentPrincipal;
  const { facts } = yield* loadFacts(principal, { workspace, document: null, thread: null });
  yield* authorize(facts, { _tag: "workspace.billing" });
  const sql = yield* D1Client.D1Client;
  const [sub] = yield* sql<{
    customer: string;
    subscription: string;
    status: string;
  }>`select customer,subscription,status from subscriptions where workspace_id=${workspace}`.pipe(
    Effect.orDie,
  );
  const { origin } = yield* AccountSettings;
  const provider = yield* BillingStripe;
  return { plans, sql, sub, provider, returnUrl: `${origin}/settings/w/${workspace}/billing` };
});
const paidPlan = Effect.fn("billing.paidPlan")(function* (
  id: WorkspaceId,
  plans: Extract<PlanSettingsShape, { billing: "managed" }>["plans"],
  payload: { readonly plan: string; readonly seats: number },
) {
  const sql = yield* D1Client.D1Client;
  const plan = Array.findFirst(plans.paid, (p) => p.name === payload.plan);
  if (Option.isNone(plan))
    return yield* Effect.fail(new InvalidInput({ field: "plan", message: "Unknown paid plan." }));
  const [usage] = yield* sql<{
    members: number;
  }>`select members from usage where workspace_id=${id}`.pipe(Effect.orDie);
  if (usage === undefined || usage.members > payload.seats)
    return yield* Effect.fail(
      new InvalidInput({ field: "seats", message: "Seats must cover the current members." }),
    );
  return plan.value;
});

export const BillingLive = HttpApiBuilder.group(HostedApi, "billing", (handlers) =>
  Effect.gen(function* () {
    const all = yield* Effect.context<
      D1Client.D1Client | AccountSettings | PlanSettings | Principals | BillingStripe
    >();
    const ctx = Context.pick(
      D1Client.D1Client,
      AccountSettings,
      PlanSettings,
      Principals,
      BillingStripe,
    )(all);
    return handlers
      .handle("checkout", ({ params: { id }, payload }) =>
        Effect.gen(function* () {
          const { plans, sql, sub, provider, returnUrl } = yield* owner(id);
          if (provider.fixture === true) {
            const chosen = yield* paidPlan(id, plans, payload);
            yield* applyPlan(id, chosen.name, payload.seats);
            return { url: returnUrl };
          }
          const stripe = provider.client();
          if (sub !== undefined && sub.status !== "canceled" && sub.status !== "incomplete_expired")
            return yield* Effect.fail(
              new InvalidInput({ message: "Manage the existing subscription in the portal." }),
            );
          const plan = yield* paidPlan(id, plans, payload);
          // Persist the attempt before contacting Stripe so concurrent requests and retries
          // use one idempotency key even if the Worker stops after Stripe creates the session.
          const attempt = randomId("checkout");
          yield* sql`insert or ignore into billing_checkouts(workspace_id,attempt,price,seats,customer)
            values (${id},${attempt},${plan.priceId},${payload.seats},${sub?.customer ?? null})`.pipe(
            Effect.orDie,
          );
          const [pending] = yield* sql<{
            attempt: string;
            price: string;
            seats: number;
            customer: string | null;
            session: string | null;
          }>`select attempt,price,seats,customer,session from billing_checkouts where workspace_id=${id}`.pipe(
            Effect.orDie,
          );
          if (pending === undefined)
            return yield* Effect.fail(new InvalidInput({ message: "Retry checkout." }));
          const sessionId = pending.session;
          const session =
            sessionId === null
              ? yield* Effect.tryPromise(() =>
                  stripe.checkout.sessions.create(
                    {
                      mode: "subscription",
                      success_url: returnUrl,
                      cancel_url: returnUrl,
                      client_reference_id: id,
                      ...(pending.customer === null ? {} : { customer: pending.customer }),
                      subscription_data: { metadata: { workspace_id: id } },
                      line_items: [{ price: pending.price, quantity: pending.seats }],
                    },
                    { idempotencyKey: pending.attempt },
                  ),
                ).pipe(
                  Effect.catch(({ cause }) => {
                    if (
                      !(cause instanceof Stripe.errors.StripeInvalidRequestError) ||
                      (cause.statusCode !== 400 && cause.statusCode !== 404)
                    )
                      return Effect.die(cause);
                    // Stripe refused the parameters before creating a session. A new request may select another active price.
                    return sql`delete from billing_checkouts where workspace_id=${id} and attempt=${pending.attempt} and session is null`.pipe(
                      Effect.orDie,
                      Effect.andThen(
                        Effect.fail(
                          new InvalidInput({
                            message:
                              "Stripe refused the checkout parameters. Check the price and seat count before retrying.",
                          }),
                        ),
                      ),
                    );
                  }),
                )
              : yield* Effect.promise(() => stripe.checkout.sessions.retrieve(sessionId));
          if (pending.session === null)
            yield* sql`update billing_checkouts set session=${session.id} where workspace_id=${id} and attempt=${pending.attempt}`.pipe(
              Effect.orDie,
            );
          if (
            session.status === "expired" ||
            (session.status === "complete" &&
              sub !== undefined &&
              session.subscription === sub.subscription)
          ) {
            yield* sql`delete from billing_checkouts where workspace_id=${id} and attempt=${pending.attempt}`.pipe(
              Effect.orDie,
            );
            return yield* Effect.fail(
              new InvalidInput({ message: "The previous checkout has ended. Retry checkout." }),
            );
          }
          if (session.status !== "open" || session.url === null)
            return yield* Effect.fail(
              new InvalidInput({
                message: "Checkout is complete. Waiting for subscription confirmation.",
              }),
            );
          if (pending.price !== plan.priceId || pending.seats !== payload.seats) {
            // A returned checkout page can still be paid. Expire it before allowing a replacement.
            yield* Effect.promise(() => stripe.checkout.sessions.expire(session.id));
            yield* sql`delete from billing_checkouts where workspace_id=${id} and attempt=${pending.attempt}`.pipe(
              Effect.orDie,
            );
            return yield* new InvalidInput({
              message: "The prior checkout was closed. Retry with the new seats or plan.",
            });
          }
          return { url: session.url };
        }).pipe(Effect.provideContext(ctx)),
      )
      .handle("portal", ({ params: { id } }) =>
        Effect.gen(function* () {
          const { provider, sub, returnUrl } = yield* owner(id);
          if (provider.fixture === true) return { url: returnUrl };
          const stripe = provider.client();
          if (sub === undefined)
            return yield* Effect.fail(
              new InvalidInput({ message: "This workspace has no billing customer." }),
            );
          const portal = yield* Effect.promise(() =>
            stripe.billingPortal.sessions.create({ customer: sub.customer, return_url: returnUrl }),
          );
          return { url: portal.url };
        }).pipe(Effect.provideContext(ctx)),
      );
  }),
);
export const WebhookRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<HostedEnv | BillingStripe | PlanSettings>();
    return yield* router.add(
      "POST",
      "/api/billing/webhook",
      Effect.gen(function* () {
        const plans = yield* PlanSettings;
        if (plans.billing === "off") return HttpServerResponse.empty({ status: 404 });
        const { client, signingSecret, fixture } = yield* BillingStripe;
        if (fixture === true) return HttpServerResponse.empty({ status: 404 });
        if (String.isEmpty(signingSecret)) return HttpServerResponse.empty({ status: 503 });
        const request = yield* HttpServerRequest.HttpServerRequest;
        const signature = request.headers["stripe-signature"];
        if (signature === undefined) return HttpServerResponse.empty({ status: 400 });
        const body = yield* request.text;
        const event = yield* Effect.tryPromise(() =>
          verifyEvent(client(), body, signature, signingSecret),
        ).pipe(Effect.option);
        if (Option.isNone(event)) return HttpServerResponse.empty({ status: 400 });
        yield* synchronize(event.value);
        return HttpServerResponse.empty({ status: 204 });
      }).pipe(Effect.provideContext(context), Effect.orDie),
    );
  }),
);
