import { Slug } from "@prddd/contract";
import { Limits, PaidLimits, type WorkspaceId } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import {
  Array,
  DateTime,
  Option,
  Struct,
  Context,
  Effect,
  Layer,
  Match,
  Schema,
  String,
} from "effect";

import { AccountSettings, SettingsInvalid, planOf } from "./auth.ts";
import { HostedEnv } from "./env.ts";

// Plans are configuration, not code (spec.hosted-launch.entitlements): the `PLANS` binding holds
// every limit as JSON, and nothing here depends on its numbers.

/**
 * A paid plan: its name, its Stripe price and its limits. Its member limit is the seats bought (see
 * spec.hosted-launch.billing), so the binding gives every limit but `members`.
 */
export const PaidPlan = Schema.Struct({
  limits: PaidLimits,
  name: Slug,
  priceId: Schema.NonEmptyString,
});
export type PaidPlan = typeof PaidPlan.Type;

/** What the `PLANS` binding holds. */
export const Plans = Schema.Struct({
  free: Limits,
  graceDays: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  paid: Schema.Array(PaidPlan),
});
export type Plans = typeof Plans.Type;

/** The deployment's plans: under managed billing those `PLANS` holds; with billing off, none. */
export type PlanSettingsShape =
  | { readonly billing: "off" }
  | { readonly billing: "managed"; readonly plans: Plans };

/** Every limit `null`: what a self-hosted workspace has. */
export const unlimited: Limits = {
  guestsPerPrd: null,
  members: null,
  privatePrds: null,
  prds: null,
  publicPrds: null,
};

const PlansJson = Schema.fromJsonString(Plans);

export class PlanSettings extends Context.Service<PlanSettings, PlanSettingsShape>()(
  "@prddd/hosted/PlanSettings",
) {
  /**
   * Decodes `PLANS` under managed billing, and fails with `SettingsInvalid` naming the field that
   * does not decode. With billing off it reads no `PLANS`.
   */
  static readonly layer = Layer.effect(
    PlanSettings,
    Effect.gen(function* () {
      const { billing } = yield* AccountSettings;
      const env = yield* HostedEnv;
      return yield* Match.value(billing).pipe(
        Match.when("off", () => Effect.succeed(PlanSettings.of({ billing: "off" }))),
        Match.when("managed", () =>
          String.isEmpty(String.trim(env.PLANS))
            ? Effect.fail(
                new SettingsInvalid({
                  message: "PLANS is unset; managed billing needs the plans.",
                }),
              )
            : Schema.decodeEffect(PlansJson)(env.PLANS).pipe(
                Effect.map((plans) => PlanSettings.of({ billing: "managed", plans })),
                Effect.mapError(
                  (error) =>
                    new SettingsInvalid({ message: `PLANS does not decode: ${error.message}` }),
                ),
              ),
        ),
        Match.exhaustive,
      );
    }),
  );
}

export interface SubscriptionStanding {
  plan: string;
  status: string;
  grace_ends_at: string | null;
  cancel_at_period_end: number;
  seats: number;
}
export const standingOf = (
  settings: PlanSettingsShape,
  sub: SubscriptionStanding | null,
  now: DateTime.Utc,
) => {
  const base = {
    billing: settings.billing,
    plan: planOf(settings.billing),
    graceEndsAt: null,
    status: "free" as const,
  };
  if (settings.billing === "off") return { ...base, limits: unlimited };
  if (sub === null) return { ...base, limits: settings.plans.free };
  const paid = Array.findFirst(settings.plans.paid, (p) => p.name === sub.plan);
  const graceEndsAt = Option.getOrUndefined(
    Option.flatMap(Option.fromNullOr(sub.grace_ends_at), DateTime.make),
  );
  const inGrace =
    sub.status === "past_due" && graceEndsAt !== undefined && DateTime.isLessThan(now, graceEndsAt);
  if (Option.isNone(paid) || (sub.status !== "active" && sub.status !== "trialing" && !inGrace))
    return { ...base, limits: settings.plans.free, status: "canceled" as const };
  return {
    ...base,
    plan: paid.value.name,
    limits: Struct.assign(paid.value.limits, { members: sub.seats }),
    graceEndsAt: inGrace ? graceEndsAt : null,
    status: inGrace
      ? ("past_due" as const)
      : sub.cancel_at_period_end === 1
        ? ("canceling" as const)
        : ("active" as const),
  };
};
export const planOfWorkspace = Effect.fn("planOfWorkspace")(function* (workspace: WorkspaceId) {
  const settings = yield* PlanSettings;
  const now = yield* DateTime.now;
  if (settings.billing === "off") return standingOf(settings, null, now);
  const sql = yield* D1Client.D1Client;
  const [sub] =
    yield* sql<SubscriptionStanding>`select plan,status,grace_ends_at,cancel_at_period_end,seats from subscriptions where workspace_id=${workspace}`.pipe(
      Effect.orDie,
    );
  return standingOf(settings, sub ?? null, now);
});
