import { Stripe } from "stripe";
import { Array, DateTime, Effect, Option, Predicate, Schema } from "effect";
import { WorkspaceId } from "@prddd/contract/hosted";
import { BillingStripe } from "./stripe.ts";
import { PlanSettings } from "../plans.ts";
import { HostedEnv } from "../env.ts";

const subscriptionId = (event: Stripe.Event) => {
  if (event.type === "checkout.session.completed") {
    const sub = event.data.object.subscription;
    return Predicate.isString(sub) ? sub : sub?.id;
  }
  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted" ||
    event.type === "customer.subscription.paused" ||
    event.type === "customer.subscription.resumed"
  )
    return event.data.object.id;
  if (event.type === "invoice.payment_failed" || event.type === "invoice.paid") {
    const sub = event.data.object.parent?.subscription_details?.subscription;
    return Predicate.isString(sub) ? sub : sub?.id;
  }
  return undefined;
};

/** Re-read Stripe after concurrent updates. D1 batches atomically mark only applied events. */
export const synchronize = Effect.fn("billing.synchronize")(function* (event: Stripe.Event) {
  const id = subscriptionId(event);
  if (id === undefined) return undefined;
  const { DB } = yield* HostedEnv;
  const { client } = yield* BillingStripe;
  const settings = yield* PlanSettings;
  if (settings.billing === "off") return undefined;
  const paid = settings.plans.paid;
  const read = (sql: string, ...args: ReadonlyArray<string | number>) =>
    DB.prepare(sql).bind(...args);
  const workspaceFor = Schema.decodeUnknownEffect(WorkspaceId);
  // loop: retry when a competing delivery changes the workspace revision during the Stripe read.
  for (let attempt = 0; attempt < 5; attempt++) {
    const duplicate = yield* Effect.promise(() =>
      read("select id from billing_events where id=?", event.id).first(),
    );
    if (duplicate !== null) return undefined;
    const stripe = client();
    // Resolve the workspace before taking the revision snapshot. The final fetch happens after it.
    const initial: Stripe.Subscription = yield* Effect.promise(() =>
      stripe.subscriptions.retrieve(id),
    );
    if (initial.metadata.workspace_id === undefined) return undefined;
    const ws: WorkspaceId = yield* workspaceFor(initial.metadata.workspace_id).pipe(Effect.orDie);
    const row = yield* Effect.promise(() =>
      read(
        "select revision,stripe_updated,stripe_created,subscription,status,plan,grace_invoice from subscriptions where workspace_id=?",
        ws,
      ).first<{
        revision: number;
        stripe_updated: number;
        stripe_created: number;
        status: string;
        plan: string;
        grace_invoice: string | null;
        subscription: string;
      }>(),
    );
    const sub = yield* Effect.promise(() => stripe.subscriptions.retrieve(id));
    if (sub.metadata.workspace_id !== ws)
      return yield* Effect.die("Subscription workspace changed.");
    const item = yield* Array.head(sub.items.data).pipe(Effect.fromOption, Effect.orDie);
    if (Array.length(sub.items.data) !== 1)
      return yield* Effect.die("Expected one subscription price.");
    const configured = Option.getOrUndefined(
      Array.findFirst(paid, (p) => p.priceId === item.price.id),
    );
    // Retired Stripe prices still send cancellation and payment events for existing customers.
    // An unrecognized price can never create a new paid workspace entitlement.
    const plan = configured?.name ?? (row?.subscription === id ? "free" : undefined);
    if (plan === undefined) return undefined;
    const now = yield* DateTime.now;
    const when = DateTime.formatIso(now);
    const mark = read(
      "insert or ignore into billing_events(id,type,received_at) values(?,?,?)",
      event.id,
      event.type,
      when,
    );
    const invoice = Predicate.isString(sub.latest_invoice)
      ? sub.latest_invoice
      : (sub.latest_invoice?.id ?? null);
    const failedCurrentInvoice =
      event.type === "invoice.payment_failed" && event.data.object.id === invoice;
    // Until Stripe delivers the matching failed invoice, grant a provisional window from
    // observation. The first actual failure replaces it even when events arrive out of order.
    const graceStart = failedCurrentInvoice ? DateTime.makeUnsafe(event.created * 1000) : now;
    const grace = DateTime.formatIso(DateTime.add(graceStart, { days: settings.plans.graceDays }));
    // Stripe creation timestamps have one-second resolution. A second completed
    // checkout for a canceled subscription can legitimately have the same timestamp.
    let replacesAtSameTime = false;
    if (row !== null && row.subscription !== id && row.stripe_created === sub.created) {
      const checkout = yield* Effect.promise(() =>
        read(
          "select session from billing_checkouts where workspace_id=? and session is not null",
          ws,
        ).first<{ session: string }>(),
      );
      if (checkout !== null) {
        const completed = yield* Effect.promise(() =>
          stripe.checkout.sessions.retrieve(checkout.session),
        );
        replacesAtSameTime = completed.status === "complete" && completed.subscription === id;
      } else {
        replacesAtSameTime =
          (row.status === "canceled" || row.status === "incomplete_expired") &&
          sub.status !== "canceled" &&
          sub.status !== "incomplete_expired";
      }
    }
    if (
      row !== null &&
      (row.subscription === id
        ? row.stripe_updated > event.created
        : row.stripe_created > sub.created ||
          (row.stripe_created === sub.created && !replacesAtSameTime))
    ) {
      if (row.subscription === id && sub.status === "past_due" && failedCurrentInvoice) {
        // The first failure can arrive after a later update. Shorten the current grace
        // window only if this exact revision still represents the same unpaid invoice.
        const earlier = read(
          "update subscriptions set grace_ends_at=case when grace_invoice is ? and grace_confirmed=1 then min(grace_ends_at,?) else ? end,grace_invoice=?,grace_confirmed=1,revision=revision+1 where workspace_id=? and revision=? and status='past_due'",
          invoice ?? "",
          grace,
          grace,
          invoice ?? "",
          ws,
          row.revision,
        );
        const [updated] = yield* Effect.promise(() =>
          DB.batch([
            earlier,
            read(
              "insert or ignore into billing_events(id,type,received_at) select ?,?,? where changes()=1",
              event.id,
              event.type,
              when,
            ),
          ]),
        );
        if (updated?.meta.changes !== 1) continue;
      } else yield* Effect.promise(() => mark.run());
      return undefined;
    }
    const revision = row?.revision ?? 0;
    const values = [
      ws,
      plan,
      sub.status,
      Predicate.isString(sub.customer) ? sub.customer : sub.customer.id,
      id,
      item.quantity ?? 1,
      DateTime.formatIso(DateTime.makeUnsafe(item.current_period_end * 1000)),
      Number(sub.cancel_at_period_end),
      sub.status === "past_due" ? grace : null,
      sub.created,
      event.created,
      revision + 1,
      Number(failedCurrentInvoice && sub.status === "past_due"),
      sub.status === "past_due" ? invoice : null,
    ];
    const change =
      DB.prepare(`insert into subscriptions(workspace_id,plan,status,customer,subscription,seats,period_end,cancel_at_period_end,grace_ends_at,stripe_created,stripe_updated,revision,grace_confirmed,grace_invoice)
      select ?,?,?,?,?,?,?,?,?,?,?,?,?,? where coalesce((select revision from subscriptions where workspace_id=?),0)=?
      on conflict(workspace_id) do update set plan=excluded.plan,status=excluded.status,customer=excluded.customer,subscription=excluded.subscription,seats=excluded.seats,period_end=excluded.period_end,cancel_at_period_end=excluded.cancel_at_period_end,
      grace_ends_at=case when excluded.status='past_due' and subscriptions.subscription=excluded.subscription and subscriptions.grace_invoice is excluded.grace_invoice then case when excluded.grace_confirmed=1 and subscriptions.grace_confirmed=0 then excluded.grace_ends_at when excluded.grace_confirmed=1 then min(subscriptions.grace_ends_at,excluded.grace_ends_at) else coalesce(subscriptions.grace_ends_at,excluded.grace_ends_at) end else excluded.grace_ends_at end,
      grace_confirmed=case when excluded.status='past_due' and subscriptions.subscription=excluded.subscription and subscriptions.grace_invoice is excluded.grace_invoice then max(subscriptions.grace_confirmed,excluded.grace_confirmed) else excluded.grace_confirmed end,
      grace_invoice=excluded.grace_invoice,stripe_created=excluded.stripe_created,stripe_updated=excluded.stripe_updated,revision=excluded.revision`).bind(
        ...values,
        ws,
        revision,
      );
    const recorded = read(
      "insert or ignore into billing_events(id,type,received_at) select ?,?,? where changes()=1",
      event.id,
      event.type,
      when,
    );
    const result = yield* Effect.promise(() => DB.batch([change, recorded]));
    if (result[0]?.meta.changes === 1) return undefined;
  }
  return yield* Effect.die("Concurrent subscription changes; retry this delivery.");
});
export const verifyEvent = (stripe: Stripe, body: string, signature: string, secret: string) =>
  stripe.webhooks.constructEventAsync(
    body,
    signature,
    secret,
    undefined,
    Stripe.createSubtleCryptoProvider(),
  );
