import { Schema } from "effect";
import { VariantSchema } from "effect/schema";

import { Slug } from "../manifest.ts";

export const Dimension = Schema.Literals(["members", "prds", "privatePrds", "publicPrds"]);
export type Dimension = typeof Dimension.Type;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * A plan's limits, declared once: `limits`, the default, is what a workspace has, and `paid` is what
 * a paid plan's configuration gives, which has no `members`: a paid plan's member limit is its seats.
 */
const LimitsVariants = VariantSchema.make({
  defaultVariant: "limits",
  variants: ["limits", "paid"],
});

const LimitsFields = LimitsVariants.Struct({
  guestsPerPrd: Schema.NullOr(Count),
  members: LimitsVariants.FieldOnly(["limits"])(Schema.NullOr(Count)),
  privatePrds: Schema.NullOr(Count),
  prds: Schema.NullOr(Count),
  publicPrds: Schema.NullOr(Count),
});

/** A plan's limits; `null` is unlimited. */
export const Limits = LimitsVariants.extract(LimitsFields, "limits");
export type Limits = typeof Limits.Type;

/** A paid plan's limits as its configuration gives them: every limit but `members`. */
export const PaidLimits = LimitsVariants.extract(LimitsFields, "paid");
export type PaidLimits = typeof PaidLimits.Type;

/** What a workspace's plan allows, what it uses, and what is over. */
export const Entitlements = Schema.Struct({
  billing: Schema.Literals(["managed", "off"]),
  graceEndsAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  limits: Limits,
  overLimit: Schema.Array(Dimension),
  /** `free`, `team` or `self-hosted`. */
  plan: Slug,
  status: Schema.Literals(["free", "active", "past_due", "canceling", "canceled"]),
  usage: Schema.Record(Dimension, Count),
});
export type Entitlements = typeof Entitlements.Type;
