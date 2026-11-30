import { GateApproval, PlanViewRecord } from "@prddd/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

// THE MODEL AND MESSAGES OF A PLAN'S SOURCE (spec.hosted-launch.plan-source)
//
// `HostedModel.planSource` is one field and `HostedMessage.PlanSource` one case, so this screen
// shares nothing else with the others. Its Commands and update are in `planSource.ts`, its views
// in `view/planSourceView.ts`.

/** What the notice and the approvals are drawn from, once the plan's facts have arrived. */
export const PlanFacts = Schema.Struct({
  /** The latest approvals the room holds, each with the revisions it was made against. */
  approvals: Schema.Array(Schema.toType(GateApproval)),
  /** Each revision of the PRD and the spec by its ID, to its number. A reader who may not see history has none. */
  numbers: Schema.Record(Schema.String, Schema.Int),
  record: Schema.toType(PlanViewRecord),
});
export type PlanFacts = typeof PlanFacts.Type;

/** The plan's source as it loads, for the PRD the reader shows. */
export const PlanSource = UiSchema.TaggedEnum({
  Failed: { document: Schema.String, error: Schema.String },
  Idle: {},
  Loading: { document: Schema.String },
  Shown: { document: Schema.String, facts: PlanFacts },
});
export type PlanSource = typeof PlanSource.Type;

/** A hosted build that has asked for no plan. */
export const NO_PLAN_SOURCE: PlanSource = PlanSource.Idle();

/** What happens to the plan's source, named as a fact. */
export const PlanSourceMessage = UiSchema.TaggedEnum({
  /** "Try again" under the notice that says the plan could not be checked. */
  ClickedRetryPlanSource: {},
  /** The plan record, the revisions and the approvals of a PRD, or why the record did not arrive. */
  SettledLoadPlanSource: {
    document: Schema.String,
    result: Schema.Result(PlanFacts, Schema.String),
  },
});
export type PlanSourceMessage = typeof PlanSourceMessage.Type;
