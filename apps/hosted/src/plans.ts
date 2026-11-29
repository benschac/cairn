import { Slug } from "@prddd/contract";
import { Limits, PaidLimits, type WorkspaceId } from "@prddd/contract/hosted";
import { Context, Effect, Layer, Match, Schema, String } from "effect";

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

/**
 * The plan `workspace` is on, with its limits and its subscription's status. Until billing
 * (spec.hosted-launch.billing) keeps subscriptions, every workspace is on its deployment's plan
 * before any subscription: `free` under managed billing, `self-hosted` with every limit `null`
 * with billing off. `planOf` in `auth.ts` names that plan, for `/api/me` too.
 */
export const planOfWorkspace = Effect.fn("planOfWorkspace")(function* (_workspace: WorkspaceId) {
  const settings = yield* PlanSettings;
  const limits = Match.value(settings).pipe(
    Match.discriminatorsExhaustive("billing")({
      managed: ({ plans }) => plans.free,
      off: () => unlimited,
    }),
  );
  return {
    billing: settings.billing,
    graceEndsAt: null,
    limits,
    plan: planOf(settings.billing),
    status: "free" as const,
  };
});
