import { Entitlements } from "@prddd/contract/hosted";
import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Effect, Option, Result, Schema, Struct } from "effect";
import { expect } from "vitest";

import { Viewer } from "../../src/app.ts";
import { BillingMessage, KEPT_NOTE, minimumSeats, seatsOf } from "../../src/hosted/billing.ts";
import {
  LoadBilling,
  OpenPortal,
  StartCheckout,
  billingMessage,
  seatsNote,
} from "../../src/hosted/billingUpdate.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { SettingsMessage, type Rejection } from "../../src/hosted/settings.ts";
import { LoadAgents, settingsMessage } from "../../src/hosted/settingsUpdate.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { LoadUrl, PushUrl } from "../../src/route.ts";
import { UrlRequest, urlFromString } from "../../src/url.ts";
import { byRole, data, sent, type ViewerSteps } from "../fixtures.ts";
import { ACME_MEMBER, ACME_OWNER, refusal } from "./settingsSupport.ts";
import { ACME, PERSONAL, inHostedBuild, meOf, signedIn } from "./support.ts";

const completed = Message.CompletedNavigation();

const BILLING_PATH = `/settings/w/${ACME.id}/billing`;
const AGENTS_PATH = `/settings/w/${ACME.id}/agents`;

const LIMITS = {
  guestsPerPrd: 5,
  members: 3,
  privatePrds: 3,
  prds: 3,
  publicPrds: null,
};

/** What `GET /api/workspaces/:id/entitlements` says; each field of `overrides` replaces the free plan's. */
const standingOf = (overrides: Record<string, unknown> = {}) =>
  Schema.decodeUnknownSync(Entitlements)(
    Struct.assign(
      {
        billing: "managed",
        graceEndsAt: null,
        limits: LIMITS,
        overLimit: [],
        plan: "free",
        status: "free",
        usage: { members: 3, privatePrds: 1, prds: 2, publicPrds: 1 },
      },
      overrides,
    ),
  );

/** The paid plan with five seats, which `checkout.session.completed` makes of the workspace. */
const TEAM = standingOf({
  limits: Struct.assign(LIMITS, { members: 5, prds: null, privatePrds: null }),
  plan: "team",
  status: "active",
});

const loaded = (result: Result.Result<Entitlements, Rejection>) =>
  billingMessage(BillingMessage.SettledLoadBilling({ result, workspace: ACME.id }));

const checkoutAnswered = (request: number, result: Result.Result<string, Rejection>) =>
  billingMessage(BillingMessage.SettledStartCheckout({ request, result, workspace: ACME.id }));

const portalAnswered = (request: number, result: Result.Result<string, Rejection>) =>
  billingMessage(BillingMessage.SettledOpenPortal({ request, result, workspace: ACME.id }));

/** The browser stored the workspace a person opened. */
const remembered = (id: string) => (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

/** Ada, in Acme with `workspace`'s role, opens the billing page, which answers with `result`. */
const atBilling = (workspace: typeof ACME_OWNER, result: Result.Result<Entitlements, Rejection>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: urlFromString(`https://cairn.test${BILLING_PATH}`),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL, workspace])));
    s.pipe(remembered(ACME.id));
    s.resolve(LoadBilling.make({ workspace: ACME.id }), loaded(result));
    return s;
  });

const upgrade = byRole("button", { name: "Upgrade" });
const manage = byRole("button", { name: "Manage or cancel billing" });
const seats = byRole("spinbutton", { name: "Seats" });

// THE PLAN

it.effect(
  "the paid plan shows its name, status, seats, limits and usage, with the manage and cancel action and no upgrade",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atBilling(ACME_OWNER, Result.succeed(TEAM));
        s.expect(byRole("heading", { name: "Billing" })).toExist();
        s.expect(data("plan", "team")).toHaveText("Plan: Team. Status: Active.");
        s.expect(data("seats")).toHaveText(/Seats: 5\./u);
        s.expect(data("usage", "members")).toHaveText("Members: 3 of 5");
        s.expect(data("usage", "prds")).toHaveText("PRDs: 2 of no limit");
        s.expect(data("usage", "publicPrds")).toHaveText("Public PRDs: 1 of no limit");
        s.expect(manage).toExist();
        s.expect(upgrade).toBeAbsent();
        s.expect(data("over-limit")).toBeAbsent();
        s.expect(data("kept")).toBeAbsent();
        s.expectNone();
      }),
    ),
);

it.effect(
  "a plan set to cancel says so, and a free plan has an upgrade and nothing to manage",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const canceling = yield* atBilling(
          ACME_OWNER,
          Result.succeed(standingOf({ plan: "team", status: "canceling" })),
        );
        canceling.expect(data("canceling")).toExist();
        canceling.expect(manage).toExist();

        const free = yield* atBilling(ACME_OWNER, Result.succeed(standingOf()));
        free.expect(data("plan", "free")).toHaveText("Plan: Free. Status: Free.");
        free.expect(upgrade).toExist();
        free.expect(manage).toBeAbsent();
      }),
    ),
);

it.effect(
  "a failed payment shows the grace date and that every PRD stays and exports; the lapse after it shows the free limits over their usage",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const pastDue = yield* atBilling(
          ACME_OWNER,
          Result.succeed(
            standingOf({
              graceEndsAt: "2026-12-10T10:00:00.000Z",
              limits: Struct.assign(LIMITS, { members: 5, prds: null, privatePrds: null }),
              plan: "team",
              status: "past_due",
            }),
          ),
        );
        pastDue.expect(data("grace")).toHaveText(/until 2026-12-10/u);
        pastDue.expect(data("kept")).toHaveText(KEPT_NOTE);
        pastDue.expect(manage).toExist();

        const lapsed = yield* atBilling(
          ACME_OWNER,
          Result.succeed(
            standingOf({
              overLimit: ["prds", "privatePrds"],
              status: "canceled",
              usage: { members: 3, privatePrds: 5, prds: 5, publicPrds: 0 },
            }),
          ),
        );
        lapsed.expect(data("canceled")).toExist();
        lapsed
          .expect(data("over", "prds"))
          .toHaveText(/PRDs: 5 of 3\. Creating or importing PRDs is blocked/u);
        lapsed
          .expect(data("over", "privatePrds"))
          .toHaveText(
            /Private PRDs: 5 of 3\. Making a PRD private, and creating or importing one, which starts private, is blocked/u,
          );
        lapsed.expect(data("over", "members")).toBeAbsent();
        lapsed.expect(data("kept")).toHaveText(KEPT_NOTE);
        // The ended subscription can be bought again, and its invoices are still the portal's.
        lapsed.expect(upgrade).toExist();
        lapsed.expect(manage).toExist();
      }),
    ),
);

it.effect("a member sees the plan and no way to change it; with billing off nobody does", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const member = yield* atBilling(ACME_MEMBER, Result.succeed(standingOf()));
      member.expect(data("plan", "free")).toExist();
      member.expect(upgrade).toBeAbsent();
      member.expect(manage).toBeAbsent();

      const unbilled = yield* atBilling(
        ACME_OWNER,
        Result.succeed(
          standingOf({
            billing: "off",
            limits: {
              guestsPerPrd: null,
              members: null,
              privatePrds: null,
              prds: null,
              publicPrds: null,
            },
            plan: "self-hosted",
          }),
        ),
      );
      unbilled.expect(data("billing-off")).toExist();
      unbilled.expect(data("usage", "members")).toHaveText("Members: 3 of no limit");
      unbilled.expect(upgrade).toBeAbsent();
      unbilled.expect(manage).toBeAbsent();
    }),
  ),
);

it.effect("a person the API gives a 404 sees Not available, and any other failure says why", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const hidden = yield* atBilling(ACME_OWNER, Result.fail(refusal("Not found.", 404)));
      hidden.expect(byRole("heading", { name: "Not available" })).toExist();
      hidden.expect(byRole("heading", { name: "Billing" })).toBeAbsent();

      const broken = yield* atBilling(
        ACME_OWNER,
        Result.fail(refusal("Something went wrong.", 500)),
      );
      broken.expect(byRole("alert")).toHaveText("The plan did not load: Something went wrong.");
    }),
  ),
);

it.effect("the settings strip has a Billing tab that marks the page", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atBilling(ACME_OWNER, Result.succeed(standingOf()));
      s.expect(byRole("link", { name: "Billing" })).toHaveAttribute("aria-current", "page");
    }),
  ),
);

// UPGRADING AND MANAGING

it.effect(
  "Upgrade starts at the members the workspace has, refuses fewer seats without sending anything, and sends the seats chosen to checkout",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atBilling(ACME_OWNER, Result.succeed(standingOf()));
        s.expect(seats).toHaveValue("3");

        s.type(seats, "2");
        s.click(upgrade);
        s.expect(byRole("alert")).toHaveText(seatsNote(3));
        s.expectNone();
        s.click(byRole("button", { name: "Dismiss" }));
        s.expect(byRole("alert")).toBeAbsent();

        s.type(seats, "5");
        s.click(upgrade);
        s.expectExact(StartCheckout.make({ request: 1, seats: 5, workspace: ACME.id }));
        s.expect(data("working")).toHaveText("Opening checkout...");
        s.expect(upgrade).toBeDisabled();
        s.expect(seats).toBeDisabled();
        s.resolve(
          StartCheckout.make({ request: 1, seats: 5, workspace: ACME.id }),
          checkoutAnswered(1, Result.succeed("https://checkout.stripe.test/session")),
        );
        s.resolve(LoadUrl.make({ href: "https://checkout.stripe.test/session" }), completed);
      }),
    ),
);

it.effect(
  "a personal workspace upgrades with one seat, has no seats field, and sends one whatever the plan holds",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atBilling(
          Struct.assign(ACME_OWNER, { kind: "personal" as const }),
          Result.succeed(standingOf()),
        );
        s.expect(seats).toBeAbsent();
        s.expect(data("personal-seat")).toHaveText("A personal workspace has one seat.");
        s.click(upgrade);
        s.expectExact(StartCheckout.make({ request: 1, seats: 1, workspace: ACME.id }));
        s.resolve(
          StartCheckout.make({ request: 1, seats: 1, workspace: ACME.id }),
          checkoutAnswered(1, Result.succeed("https://checkout.stripe.test/session")),
        );
        s.resolve(LoadUrl.make({ href: "https://checkout.stripe.test/session" }), completed);
      }),
    ),
);

it.effect("a refused checkout shows the API's words and can be tried again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atBilling(ACME_OWNER, Result.succeed(standingOf()));
      s.click(upgrade);
      s.resolve(
        StartCheckout.make({ request: 1, seats: 3, workspace: ACME.id }),
        checkoutAnswered(1, Result.fail(refusal("Billing is not turned on here.", 404))),
      );
      s.expect(byRole("alert")).toHaveText("Billing is not turned on here.");
      s.click(byRole("button", { name: "Dismiss" }));
      s.click(upgrade);
      s.expectExact(StartCheckout.make({ request: 2, seats: 3, workspace: ACME.id }));
      s.resolve(
        StartCheckout.make({ request: 2, seats: 3, workspace: ACME.id }),
        checkoutAnswered(2, Result.succeed("https://checkout.stripe.test/retry")),
      );
      s.resolve(LoadUrl.make({ href: "https://checkout.stripe.test/retry" }), completed);
    }),
  ),
);

it.effect("Manage or cancel billing asks for the portal and goes where it says", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atBilling(ACME_OWNER, Result.succeed(TEAM));
      s.click(manage);
      s.expectExact(OpenPortal.make({ request: 1, workspace: ACME.id }));
      s.expect(manage).toBeDisabled();
      s.resolve(
        OpenPortal.make({ request: 1, workspace: ACME.id }),
        portalAnswered(1, Result.succeed("https://billing.stripe.test/portal")),
      );
      s.resolve(LoadUrl.make({ href: "https://billing.stripe.test/portal" }), completed);
    }),
  ),
);

it.effect(
  "the answer to a request the person left behind cannot settle the one that is waiting now",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atBilling(ACME_OWNER, Result.succeed(standingOf()));
        s.click(upgrade);
        s.expectExact(StartCheckout.make({ request: 1, seats: 3, workspace: ACME.id }));

        // The person goes to another page and comes back while request 1 is out.
        s.keepPending(StartCheckout.make({ request: 1, seats: 3, workspace: ACME.id }));
        s.pipe(followed(AGENTS_PATH));
        s.resolve(PushUrl.make({ path: AGENTS_PATH }), completed);
        s.pipe(remembered(ACME.id));
        s.resolve(
          LoadAgents.make({ workspace: ACME.id }),
          settingsMessage(
            SettingsMessage.SettledLoadAgents({
              result: Result.succeed({
                agents: [],
                documents: [],
                documentsError: Option.none(),
                members: [],
              }),
              workspace: ACME.id,
            }),
          ),
        );
        s.pipe(followed(BILLING_PATH));
        s.resolve(PushUrl.make({ path: BILLING_PATH }), completed);
        s.pipe(remembered(ACME.id));
        s.resolve(LoadBilling.make({ workspace: ACME.id }), loaded(Result.succeed(standingOf())));
        s.click(upgrade);

        // Request 1 answers late: nothing happens, and request 2 is still waited for.
        s.resolve(
          StartCheckout.make({ request: 1, seats: 3, workspace: ACME.id }),
          checkoutAnswered(1, Result.succeed("https://checkout.stripe.test/old")),
        );
        s.expect(data("working")).toHaveText("Opening checkout...");
        s.resolve(
          StartCheckout.make({ request: 2, seats: 3, workspace: ACME.id }),
          checkoutAnswered(2, Result.succeed("https://checkout.stripe.test/new")),
        );
        s.resolve(LoadUrl.make({ href: "https://checkout.stripe.test/new" }), completed);
      }),
    ),
);

it.effect("an answer that arrives after the person left the page takes them nowhere", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atBilling(ACME_OWNER, Result.succeed(TEAM));
      s.click(manage);
      s.keepPending(OpenPortal.make({ request: 1, workspace: ACME.id }));
      s.pipe(followed(AGENTS_PATH));
      s.resolve(PushUrl.make({ path: AGENTS_PATH }), completed);
      s.pipe(remembered(ACME.id));
      s.resolve(
        LoadAgents.make({ workspace: ACME.id }),
        settingsMessage(
          SettingsMessage.SettledLoadAgents({
            result: Result.succeed({
              agents: [],
              documents: [],
              documentsError: Option.none(),
              members: [],
            }),
            workspace: ACME.id,
          }),
        ),
      );
      s.resolve(
        OpenPortal.make({ request: 1, workspace: ACME.id }),
        portalAnswered(1, Result.succeed("https://billing.stripe.test/portal")),
      );
      s.expectNone();
    }),
  ),
);

// THE SEATS FIELD

it.prop(
  "a seat count is read only when it is a whole number at or above the minimum",
  {
    minimum: Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
    seats: Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: -20 })),
  },
  ({ minimum, seats: wanted }) => {
    expect(seatsOf(`${wanted}`, minimum)).toEqual(
      wanted >= minimum ? Option.some(wanted) : Option.none(),
    );
    expect(seatsOf(`${wanted}.5`, minimum)).toEqual(Option.none());
  },
);

it.effect("the minimum is the members the workspace has, and never less than one", () =>
  Effect.sync(() => {
    expect(
      minimumSeats(standingOf({ usage: { members: 0, privatePrds: 0, prds: 0, publicPrds: 0 } })),
    ).toBe(1);
    expect(minimumSeats(standingOf())).toBe(3);
  }),
);
