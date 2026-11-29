import { Schema } from "effect";

export const MaxRefinementRounds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const RefinementInput = Schema.Struct({
  maxRounds: MaxRefinementRounds,
});

export const RefinementEvents = {
  targets: Schema.Struct({ pending: Schema.Array(Schema.String) }),
};

export const RefinementContext = Schema.Struct({
  maxRounds: MaxRefinementRounds,
  pending: Schema.Array(Schema.String),
  round: Schema.Int,
});
