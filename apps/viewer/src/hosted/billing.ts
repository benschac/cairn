import { Entitlements, type Dimension } from "@cairn/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Number, Option, Schema, String } from "effect";

import { Rejection } from "./settings.ts";

// THE BILLING SETTINGS SCREEN (spec.hosted-launch.billing)
//
// What the billing page holds, and every fact about it, in one place: `HostedModel.billing` is one
// field and `HostedMessage.Billing` one case, so the screens that come after this one add their own
// beside them without editing these.

// WHAT THE ROUTES ANSWER

/** The plan the page's "Upgrade" buys: the paid plan the spec's checkout makes a workspace. */
export const PAID_PLAN = "team";

/**
 * What `POST /api/workspaces/:id/billing/checkout` takes: the plan and the seats, which are at
 * least the members the workspace has.
 */
export const CheckoutBody = Schema.Struct({
  plan: Schema.NonEmptyString,
  seats: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});

/**
 * What the checkout and customer-portal routes return: where to send the person. The spec says they
 * return a URL and gives no shape, so this is the smallest one: an object with the `url`.
 */
export const RedirectReply = Schema.Struct({ url: Schema.NonEmptyString });

/** What the page shows once the plan has arrived. */
export const Standing = Schema.toType(Entitlements);
export type Standing = typeof Standing.Type;

// THE PAGE

/** The page as it loads. `Unavailable` is a `404`: a person outside the workspace never reaches it. */
export const BillingLoad = UiSchema.TaggedEnum({
  Failed: { error: Schema.String, workspace: Schema.String },
  Idle: {},
  Listed: { standing: Standing, workspace: Schema.String },
  Loading: { workspace: Schema.String },
  Unavailable: { workspace: Schema.String },
});
export type BillingLoad = typeof BillingLoad.Type;

/** What the page is doing besides showing the plan: nothing, a request out (the one numbered `request`), or a refusal to show. */
export const BillingAction = UiSchema.TaggedEnum({
  Idle: {},
  Refused: { message: Schema.String },
  Working: { label: Schema.String, request: Schema.Int },
});
export type BillingAction = typeof BillingAction.Type;

/**
 * What the hosted build holds for the billing page: the plan, what is being done, the seats the
 * upgrade form holds, and how many requests the page has sent in its life. Each request, and the
 * answer to it, carries its number, so a late answer cannot settle a newer request.
 */
export const BillingModel = Schema.Struct({
  action: BillingAction,
  load: BillingLoad,
  requests: Schema.Int,
  /** What the seats field holds, as typed. */
  seats: Schema.String,
});
export type BillingModel = typeof BillingModel.Type;

/** A hosted build that has opened no billing page. */
export const NO_BILLING: BillingModel = {
  action: BillingAction.Idle(),
  load: BillingLoad.Idle(),
  requests: 0,
  seats: "",
};

// WHAT THE PLAN SAYS

/** The seats an upgrade starts with and may not go below: the members and pending invitations, and at least one. */
export const minimumSeats = (standing: Standing): number => Number.max(standing.usage.members, 1);

/** The seats a personal workspace buys: it has one member, who cannot invite another. */
export const PERSONAL_SEATS = 1;

const isSeatCount = Schema.is(Schema.Int);

/** The seats a field holds, when it holds a whole number of at least `minimum`. */
export const seatsOf = (text: string, minimum: number): Option.Option<number> =>
  Option.filter(
    Option.filter(Number.parse(String.trim(text)), isSeatCount),
    Number.isGreaterThanOrEqualTo(minimum),
  );

/** Whether the workspace has a plan to buy: it is on the free plan, or its subscription ended. */
export const canUpgrade = (standing: Standing): boolean =>
  standing.status === "free" || standing.status === "canceled";

/** Whether the workspace has a subscription to manage or cancel. */
export const canManage = (standing: Standing): boolean => standing.status !== "free";

/** What an over-limit dimension blocks: new reservations of it, and nothing already made. */
export const BLOCKED: Record<Dimension, string> = {
  members: "Inviting members is blocked",
  prds: "Creating or importing PRDs is blocked",
  privatePrds:
    "Making a PRD private, and creating or importing one, which starts private, is blocked",
  publicPrds: "Making a PRD public is blocked",
};

/** What every lapse and over-limit state promises. */
export const KEPT_NOTE = "Your PRDs stay as they are, and you can still export every one.";

// THE MESSAGES

/** What happens on the billing page, named as facts. */
export const BillingMessage = UiSchema.TaggedEnum({
  /** The seats field changed. */
  ChangedSeats: { seats: Schema.String },
  /** "Dismiss" on a refusal. */
  ClickedDismissRefusal: {},
  /** "Manage or cancel billing". */
  ClickedManageBilling: {},
  /** `GET /api/workspaces/:id/entitlements`: the plan, or why it did not load. */
  SettledLoadBilling: {
    result: Schema.Result(Standing, Rejection),
    workspace: Schema.String,
  },
  /** `POST /api/workspaces/:id/billing/portal`: where to go, or why not. */
  SettledOpenPortal: {
    request: Schema.Int,
    result: Schema.Result(Schema.String, Rejection),
    workspace: Schema.String,
  },
  /** `POST /api/workspaces/:id/billing/checkout`: where to go, or why not. */
  SettledStartCheckout: {
    request: Schema.Int,
    result: Schema.Result(Schema.String, Rejection),
    workspace: Schema.String,
  },
  /** "Upgrade", or Enter in the seats field. */
  SubmittedUpgrade: {},
});
export type BillingMessage = typeof BillingMessage.Type;
