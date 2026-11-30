import { Judgment, PlanInput, PlanReview, PrdSectionId, SpecSectionId } from "@prddd/contract";
import { Context, Ref, Schema } from "effect";

export const decisionFiles = [
  "prd.md",
  "spec.md",
  "spec.json",
  "manifest.json",
  "judgments.json",
] as const;
export const PlanFile = Schema.Literals(decisionFiles);
export const PendingPlan = Schema.Struct({
  review: PlanReview,
  mapped: Schema.Boolean,
  items: Schema.Array(PrdSectionId),
  sections: Schema.Array(SpecSectionId),
  judgments: Schema.Array(Judgment),
  writes: Schema.Array(Schema.Struct({ file: PlanFile, text: Schema.String })),
  /** Whether the run already said judging was skipped, so a continuation does not say it again. */
  told: Schema.Boolean,
});
export type PendingPlan = typeof PendingPlan.Type;
export const pending = (
  review: PlanReview,
  state: Partial<Omit<PendingPlan, "review">> = {},
): PendingPlan => ({
  review,
  mapped: false,
  items: [],
  sections: [],
  judgments: [],
  writes: [],
  told: false,
  ...state,
});
/** Returning a review suspends this specific running plan without reading a terminal. */
export class PlanningCheckpoint extends Schema.TaggedError<PlanningCheckpoint>()(
  "PlanningCheckpoint",
  { state: PendingPlan },
) {}
export const DecisionPayload = Schema.Struct({ input: PlanInput, state: PendingPlan });
export type DecisionPayload = typeof DecisionPayload.Type;

/** The SHA-256 of each `.cairn/` file a planning step wrote, as it wrote it. */
export class WrittenFiles extends Context.Service<
  WrittenFiles,
  Ref.Ref<Readonly<Record<string, string>>>
>()("plan/WrittenFiles") {}

/**
 * The spec decision whose question the interactive loop showed and answered. A spec.md edit made
 * while that prompt waited is planned from; any other continuation refuses it as stale.
 */
export class AskedSpecReview extends Context.Service<AskedSpecReview, string>()(
  "plan/AskedSpecReview",
) {}

/** The terminal can undo a suggested ordering before submitting its final review answer. */
export class TerminalTaskReview extends Context.Service<
  TerminalTaskReview,
  Ref.Ref<"yes" | "no" | "statements" | null>
>()("plan/TerminalTaskReview") {}
