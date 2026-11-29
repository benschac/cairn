import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Option, Result, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import { LoadUrl } from "../route.ts";
import type { Return } from "../update.ts";
import { NOT_FOUND, fetchStanding, openPortal, startCheckout } from "./api.ts";
import {
  BillingAction,
  BillingLoad,
  BillingMessage,
  canManage,
  canUpgrade,
  PERSONAL_SEATS,
  minimumSeats,
  seatsOf,
  type BillingModel,
  type Standing,
} from "./billing.ts";
import { HostedMessage } from "./message.ts";
import { Account, type HostedModel } from "./model.ts";
import { HostedRoute } from "./route.ts";
import type { Rejection } from "./settings.ts";

// WHAT THE BILLING PAGE DOES. `update.ts` calls `billingUpdated` for each `BillingMessage` and
// `billingEntered` when a route opens; nothing else of it is shared.

/** A fact of the billing page, as the hosted Message that carries it. */
export const billingMessage = (message: BillingMessage) =>
  hostedMessage(HostedMessage.Billing({ message }));

type Commands = NonNullable<Return["commands"]>;

// COMMANDS

/** Asks what the workspace's plan allows and uses. */
export const LoadBilling = Command.make(
  "LoadBilling",
  { args: { workspace: Schema.String }, mode: "switch" },
  ({ workspace }) =>
    fetchStanding(workspace).pipe(
      Effect.result,
      Effect.map((result) =>
        billingMessage(BillingMessage.SettledLoadBilling({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks for a Checkout Session for `seats` seats of the paid plan. The answer carries the request's number. */
export const StartCheckout = Command.make(
  "StartCheckout",
  { args: { request: Schema.Int, seats: Schema.Int, workspace: Schema.String } },
  ({ request, seats, workspace }) =>
    startCheckout(workspace, seats).pipe(
      Effect.result,
      Effect.map((result) =>
        billingMessage(BillingMessage.SettledStartCheckout({ request, result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks for the Customer Portal. The answer carries the request's number. */
export const OpenPortal = Command.make(
  "OpenPortal",
  { args: { request: Schema.Int, workspace: Schema.String } },
  ({ request, workspace }) =>
    openPortal(workspace).pipe(
      Effect.result,
      Effect.map((result) =>
        billingMessage(BillingMessage.SettledOpenPortal({ request, result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

// ENTERING A ROUTE

/**
 * What opening a route asks for. The billing page loads when the route is new or the Model does not
 * hold what it names; every other route leaves it as it was. A workspace that is not the person's
 * is not asked for: the page says it is not available.
 */
export const billingEntered = (
  billing: BillingModel,
  account: Account,
  maybeRoute: Option.Option<HostedRoute>,
  isShown: boolean,
): { readonly billing: BillingModel; readonly commands: Commands } => {
  const unchanged = { billing, commands: [] };
  return Option.match(
    Option.flatMap(Option.liftPredicate(account, Account.guards.SignedIn), ({ me }) =>
      Option.flatMap(Option.filter(maybeRoute, HostedRoute.guards.Billing), ({ params }) =>
        Array.findFirst(me.workspaces, (workspace) => workspace.id === params.workspace),
      ),
    ),
    {
      onNone: () => unchanged,
      onSome: (workspace) =>
        isShown && !BillingLoad.guards.Idle(billing.load) && billing.load.workspace === workspace.id
          ? unchanged
          : {
              billing: UiStruct.evolve(billing, {
                action: () => BillingAction.Idle(),
                load: () => BillingLoad.Loading({ workspace: workspace.id }),
                seats: () => "",
              }),
              commands: [LoadBilling.make({ workspace: workspace.id })],
            },
    },
  );
};

// THE MODEL

const withBilling = (model: Model, hosted: HostedModel, billing: BillingModel): Model =>
  UiStruct.evolve(model, {
    maybeHosted: () => Option.some(UiStruct.evolve(hosted, { billing: () => billing })),
  });

/** What a refused load leaves: a `404` is "Not available", anything else is the API's words. */
const failedLoad = (workspace: string, refused: Rejection): BillingLoad =>
  refused.status === NOT_FOUND
    ? BillingLoad.Unavailable({ workspace })
    : BillingLoad.Failed({ error: refused.message, workspace });

/** What the seats field holds: the plan's members at least, which is where an upgrade starts. */
const seatsStart = (standing: Standing): string => `${minimumSeats(standing)}`;

/** Whether the person at the page owns the workspace the plan is of, and the deployment bills. */
const isBillingOwner = (hosted: HostedModel, standing: Standing, workspace: string): boolean =>
  standing.billing === "managed" &&
  Account.guards.SignedIn(hosted.account) &&
  Array.some(
    hosted.account.me.workspaces,
    (each) => each.id === workspace && each.role === "owner",
  );

/** Whether the workspace is a person's own: it has one member, who cannot invite another, so an upgrade has one seat. */
const isPersonal = (hosted: HostedModel, workspace: string): boolean =>
  Account.guards.SignedIn(hosted.account) &&
  Array.some(
    hosted.account.me.workspaces,
    (each) => each.id === workspace && each.kind === "personal",
  );

/** The plan the page holds, with the workspace it is of, once it has arrived. */
const listedOf = (billing: BillingModel) =>
  Option.liftPredicate(billing.load, BillingLoad.guards.Listed);

/** Whether the address names the billing page of `workspace`: an answer that arrives after the person left it takes them nowhere. */
const isOnBilling = (hosted: HostedModel, workspace: string): boolean =>
  Option.exists(
    Option.filter(hosted.maybeRoute, HostedRoute.guards.Billing),
    ({ params }) => params.workspace === workspace,
  );

/** Whether the page may start a request: the plan is shown and no request is out. */
const isFree = (billing: BillingModel): boolean => !BillingAction.guards.Working(billing.action);

/** The request whose answer the page waits for, if it is the one numbered `request`. */
const isWaitingFor = (billing: BillingModel, request: number): boolean =>
  BillingAction.guards.Working(billing.action) && billing.action.request === request;

/**
 * The page after the answer to request `request`: the person goes where it says, or the refusal is
 * shown. An answer to anything but the request the page waits for changes nothing.
 */
const redirected = (
  model: Model,
  hosted: HostedModel,
  request: number,
  result: Result.Result<string, Rejection>,
): Return =>
  isWaitingFor(hosted.billing, request)
    ? Result.match(result, {
        onFailure: ({ message }) => ({
          model: withBilling(
            model,
            hosted,
            UiStruct.evolve(hosted.billing, { action: () => BillingAction.Refused({ message }) }),
          ),
        }),
        // The page leaves for Stripe's. If the browser brings it back as it was, the person can ask again.
        onSuccess: (href) => ({
          commands: [LoadUrl.make({ href })],
          model: withBilling(
            model,
            hosted,
            UiStruct.evolve(hosted.billing, { action: () => BillingAction.Idle() }),
          ),
        }),
      })
    : { model };

/** Starts a request: the page waits for it, numbered after the ones sent before. */
const started = (
  model: Model,
  hosted: HostedModel,
  label: string,
  command: (request: number) => Commands[number],
): Return => {
  const request = hosted.billing.requests + 1;
  return {
    commands: [command(request)],
    model: withBilling(
      model,
      hosted,
      UiStruct.evolve(hosted.billing, {
        action: () => BillingAction.Working({ label, request }),
        requests: () => request,
      }),
    ),
  };
};

/** A refusal the page makes itself, before any request is sent. */
const refusedHere = (model: Model, hosted: HostedModel, message: string): Return => ({
  model: withBilling(
    model,
    hosted,
    UiStruct.evolve(hosted.billing, { action: () => BillingAction.Refused({ message }) }),
  ),
});

/** What the seats field says when it holds fewer than the members, or no number. */
export const seatsNote = (minimum: number): string =>
  `Seats must be a whole number, at least ${minimum}, the members and pending invitations the workspace has.`;

// THE MESSAGES

/**
 * What a Message of the billing page does. A Message that no longer matches what the page holds (a
 * late answer, a click on something no longer drawn) leaves the Model as it is.
 */
export const billingUpdated = (
  model: Model,
  hosted: HostedModel,
  message: BillingMessage,
): Return =>
  BillingMessage.match(message, {
    ChangedSeats: ({ seats }) =>
      Option.isSome(listedOf(hosted.billing)) && isFree(hosted.billing)
        ? {
            model: withBilling(
              model,
              hosted,
              UiStruct.evolve(hosted.billing, { seats: () => seats }),
            ),
          }
        : { model },
    ClickedDismissRefusal: () =>
      BillingAction.guards.Refused(hosted.billing.action)
        ? {
            model: withBilling(
              model,
              hosted,
              UiStruct.evolve(hosted.billing, { action: () => BillingAction.Idle() }),
            ),
          }
        : { model },
    ClickedManageBilling: () =>
      Option.match(listedOf(hosted.billing), {
        onNone: () => ({ model }),
        onSome: ({ standing, workspace }) =>
          isFree(hosted.billing) &&
          isBillingOwner(hosted, standing, workspace) &&
          canManage(standing)
            ? started(model, hosted, "Opening billing...", (request) =>
                OpenPortal.make({ request, workspace }),
              )
            : { model },
      }),
    SettledLoadBilling: ({ result, workspace }) =>
      BillingLoad.guards.Loading(hosted.billing.load) && hosted.billing.load.workspace === workspace
        ? {
            model: withBilling(
              model,
              hosted,
              Result.match(result, {
                onFailure: (refused) =>
                  UiStruct.evolve(hosted.billing, { load: () => failedLoad(workspace, refused) }),
                onSuccess: (standing) =>
                  UiStruct.evolve(hosted.billing, {
                    load: () => BillingLoad.Listed({ standing, workspace }),
                    seats: () => seatsStart(standing),
                  }),
              }),
            ),
          }
        : { model },
    SettledOpenPortal: ({ request, result, workspace }) =>
      Option.exists(listedOf(hosted.billing), (listed) => listed.workspace === workspace) &&
      isOnBilling(hosted, workspace)
        ? redirected(model, hosted, request, result)
        : { model },
    SettledStartCheckout: ({ request, result, workspace }) =>
      Option.exists(listedOf(hosted.billing), (listed) => listed.workspace === workspace) &&
      isOnBilling(hosted, workspace)
        ? redirected(model, hosted, request, result)
        : { model },
    SubmittedUpgrade: () =>
      Option.match(listedOf(hosted.billing), {
        onNone: () => ({ model }),
        onSome: ({ standing, workspace }) => {
          if (
            !isFree(hosted.billing) ||
            !isBillingOwner(hosted, standing, workspace) ||
            !canUpgrade(standing)
          ) {
            return { model };
          }
          if (isPersonal(hosted, workspace)) {
            return started(model, hosted, "Opening checkout...", (request) =>
              StartCheckout.make({ request, seats: PERSONAL_SEATS, workspace }),
            );
          }
          const minimum = minimumSeats(standing);
          return Option.match(seatsOf(hosted.billing.seats, minimum), {
            // Nothing is sent for seats the plan could not hold: no seat is bought without the person choosing it.
            onNone: () => refusedHere(model, hosted, seatsNote(minimum)),
            onSome: (seats) =>
              started(model, hosted, "Opening checkout...", (request) =>
                StartCheckout.make({ request, seats, workspace }),
              ),
          });
        },
      }),
  });
