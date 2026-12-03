import { D1Client } from "@effect/sql-d1";
import type { WorkspaceId } from "@prddd/contract/hosted";
import { DateTime, Effect, Layer } from "effect";
import { BillingStripe } from "./stripe.ts";

const PERIOD_DAYS = 30;

/**
 * The payments provider of a local run (`PRDDD_PAYMENTS: "fixture"`). It provides the service
 * `stripe.ts` provides and calls nothing outside the machine: it holds no Stripe client, so the
 * billing routes apply the plan at once with `applyPlan`, and the webhook route is `404`.
 */
export const FixtureBilling = Layer.succeed(
  BillingStripe,
  BillingStripe.of({
    client: () => {
      throw new Error("The fixture payments provider has no Stripe client.");
    },
    signingSecret: "",
    fixture: true,
  }),
);

/** Puts the workspace on `plan` at `seats`, `active`, as a paid checkout would have. */
export const applyPlan = Effect.fn("billing.fixture.applyPlan")(function* (
  workspace: WorkspaceId,
  plan: string,
  seats: number,
) {
  const sql = yield* D1Client.D1Client;
  const now = yield* DateTime.now;
  const seconds = Math.floor(DateTime.toEpochMillis(now) / 1000);
  const periodEnd = DateTime.formatIso(DateTime.add(now, { days: PERIOD_DAYS }));
  yield* sql`insert into subscriptions(workspace_id,plan,status,customer,subscription,seats,period_end,cancel_at_period_end,grace_ends_at,grace_invoice,stripe_created,stripe_updated,revision,grace_confirmed)
    values (${workspace},${plan},'active',${`cus_local_${workspace}`},${`sub_local_${workspace}`},${seats},${periodEnd},0,null,null,${seconds},${seconds},1,0)
    on conflict(workspace_id) do update set plan=excluded.plan,status='active',seats=excluded.seats,period_end=excluded.period_end,cancel_at_period_end=0,grace_ends_at=null,grace_invoice=null,grace_confirmed=0,stripe_updated=excluded.stripe_updated,revision=subscriptions.revision+1`.pipe(
    Effect.orDie,
  );
});
