import type { Me, MyWorkspace } from "@cairn/contract/hosted";
import { Dimension } from "@cairn/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Array, DateTime, Option, Predicate, String } from "effect";

import type { Message } from "../../message.ts";
import {
  BLOCKED,
  BillingAction,
  BillingLoad,
  BillingMessage,
  KEPT_NOTE,
  canManage,
  canUpgrade,
  minimumSeats,
  type BillingModel,
  type Standing,
} from "../billing.ts";
import { billingMessage } from "../billingUpdate.ts";
import { settingsNavView, unavailableView } from "./settingsNavView.ts";

const SEATS_FIELD_ID = "billing-seats";

/** What each dimension is called on the page. */
const DIMENSION_NAMES: Record<Dimension, string> = {
  members: "Members",
  prds: "PRDs",
  privatePrds: "Private PRDs",
  publicPrds: "Public PRDs",
};

/** What the plan's status says in a few words. */
const STATUS_TEXT: Record<Standing["status"], string> = {
  active: "Active",
  canceled: "Canceled",
  canceling: "Canceling at the end of the period",
  free: "Free",
  past_due: "Payment past due",
};

/** A limit as text: the number, or that there is none. */
const allowanceText = (allowed: number | null): string =>
  Predicate.isNull(allowed) ? "no limit" : `${allowed}`;

/** One row of the limits and usage: what is used against what the plan allows. */
const usageRowView = (h: Html.H<Message>, standing: Standing, dimension: Dimension) =>
  h.li
    .key(dimension)
    .attr("data-usage", dimension)
    .children(
      `${DIMENSION_NAMES[dimension]}: ${standing.usage[dimension]} of ${allowanceText(standing.limits[dimension])}`,
      Array.contains(standing.overLimit, dimension) ? " (over the limit)" : "",
    );

/** What a lapse says: the grace a failed payment has, or that the plan ended, and what stays. */
const lapseView = (h: Html.H<Message>, standing: Standing) =>
  standing.status === "past_due"
    ? h.p
        .attr("role", "status")
        .attr("data-grace", "")
        .children(
          Option.match(Option.fromNullOr(standing.graceEndsAt), {
            onNone: () =>
              "The last payment failed. Update the payment method to keep the paid limits.",
            onSome: (ends) =>
              `The last payment failed. The paid limits hold until ${DateTime.formatIsoDateUtc(ends)}, then the free plan's apply.`,
          }),
        )
    : standing.status === "canceled"
      ? h.p
          .attr("role", "status")
          .attr("data-canceled", "")
          .children("The subscription ended. The free plan's limits apply.")
      : standing.status === "canceling"
        ? h.p
            .attr("role", "status")
            .attr("data-canceling", "")
            .children("The subscription is set to end at the close of the paid period.")
        : null;

/** The dimensions over their limit, each with what it blocks, and what stays. */
const overLimitView = (h: Html.H<Message>, standing: Standing) =>
  Array.match(standing.overLimit, {
    onEmpty: () => null,
    onNonEmpty: (dimensions) =>
      h.div.attr("data-over-limit", "").children(
        h.p.children("The workspace is over its plan's limit:"),
        h.ul.children(
          Array.map(dimensions, (dimension) =>
            h.li
              .key(dimension)
              .attr("data-over", dimension)
              .children(
                `${DIMENSION_NAMES[dimension]}: ${standing.usage[dimension]} of ${allowanceText(standing.limits[dimension])}. ${BLOCKED[dimension]} until the workspace has room for one more.`,
              ),
          ),
        ),
      ),
  });

/** The refusal or the request under way. */
const noticeView = (h: Html.H<Message>, action: BillingAction) =>
  BillingAction.match(action, {
    Idle: () => null,
    Refused: ({ message }) =>
      h.div
        .attr("data-refused", "")
        .children(
          h.p.attr("role", "alert").children(message),
          h.button
            .class("btn")
            .attr("type", "button")
            .on("click", billingMessage(BillingMessage.ClickedDismissRefusal()))
            .children("Dismiss"),
        ),
    Working: ({ label }) => h.p.attr("role", "status").attr("data-working", "").children(label),
  });

/**
 * "Upgrade", with the seats it buys, which start at the members the workspace has. A personal
 * workspace has one seat, so it has no field for them.
 */
const upgradeView = (
  h: Html.H<Message>,
  workspace: MyWorkspace,
  standing: Standing,
  billing: BillingModel,
) =>
  h.form
    .class("field")
    .attr("data-upgrade", "")
    // The page explains a seat count that does not fit, so the browser's own message does not replace it.
    .attr("novalidate", "")
    .on("submit", billingMessage(BillingMessage.SubmittedUpgrade()))
    .children(
      workspace.kind === "personal"
        ? h.p.attr("data-personal-seat", "").children("A personal workspace has one seat.")
        : [
            h.label.attr("for", SEATS_FIELD_ID).children("Seats"),
            h.input
              .id(SEATS_FIELD_ID)
              .attr("type", "number")
              .attr("min", `${minimumSeats(standing)}`)
              .attr("autocomplete", "off")
              .value(billing.seats)
              .disabled(BillingAction.guards.Working(billing.action))
              .on("input", ({ value }) =>
                billingMessage(BillingMessage.ChangedSeats({ seats: value })),
              ),
          ],
      h.button
        .class("btn")
        .attr("type", "submit")
        .disabled(BillingAction.guards.Working(billing.action))
        .children("Upgrade"),
    );

const manageView = (h: Html.H<Message>, billing: BillingModel) =>
  h.button
    .class("btn")
    .attr("type", "button")
    .disabled(BillingAction.guards.Working(billing.action))
    .on("click", billingMessage(BillingMessage.ClickedManageBilling()))
    .children("Manage or cancel billing");

const listedView = (
  h: Html.H<Message>,
  workspace: MyWorkspace,
  billing: BillingModel,
  standing: Standing,
) => {
  const isOwner = workspace.role === "owner" && standing.billing === "managed";
  return [
    standing.billing === "off"
      ? h.p
          .attr("data-billing-off", "")
          .children(
            "Billing is turned off on this deployment, so no plan is bought and no limit applies.",
          )
      : null,
    h.p
      .attr("data-plan", standing.plan)
      .children(
        `Plan: ${String.capitalize(standing.plan)}. Status: ${STATUS_TEXT[standing.status]}.`,
      ),
    h.p
      .attr("data-seats", "")
      .children(
        `Seats: ${allowanceText(standing.limits.members)}. Guests per PRD: ${allowanceText(standing.limits.guestsPerPrd)}.`,
      ),
    h.ul
      .attr("data-usages", "")
      .children(Array.map(Dimension.literals, (dimension) => usageRowView(h, standing, dimension))),
    lapseView(h, standing),
    overLimitView(h, standing),
    standing.status === "past_due" ||
    standing.status === "canceled" ||
    Array.isReadonlyArrayNonEmpty(standing.overLimit)
      ? h.p.attr("data-kept", "").children(KEPT_NOTE)
      : null,
    noticeView(h, billing.action),
    isOwner && canUpgrade(standing) ? upgradeView(h, workspace, standing, billing) : null,
    isOwner && canManage(standing) ? manageView(h, billing) : null,
  ];
};

/**
 * `/settings/w/<ws>/billing`: the plan, its status, seats, limits and usage; the grace date or the
 * dimensions over their limit with what each blocks, and that the PRDs stay and export; and for an
 * owner of a workspace that bills, "Upgrade" to checkout and "Manage or cancel billing" to the
 * portal. A person outside the workspace, whom the API gives a `404`, sees "Not available".
 */
export const billingScreenView = (h: Html.H<Message>, me: Me, id: string, billing: BillingModel) =>
  Option.match(
    Array.findFirst(me.workspaces, (workspace) => workspace.id === id),
    {
      onNone: () => unavailableView(h, "billing"),
      onSome: (workspace) =>
        BillingLoad.guards.Unavailable(billing.load)
          ? unavailableView(h, "billing")
          : h.section
              .class("hosted-screen")
              .attr("data-screen", "billing")
              .children(
                h.h2.children("Billing"),
                settingsNavView(h, workspace, "billing"),
                BillingLoad.match(billing.load, {
                  Failed: ({ error }) =>
                    h.p.attr("role", "alert").children(`The plan did not load: ${error}`),
                  Idle: () => null,
                  Listed: ({ standing }) => listedView(h, workspace, billing, standing),
                  Loading: () =>
                    h.p
                      .attr("role", "status")
                      .attr("data-loading", "")
                      .children("Loading the plan..."),
                  Unavailable: () => null,
                }),
              ),
    },
  );
