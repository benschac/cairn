import { expect, it } from "@effect/vitest";
import { Array, Option, Record, Schema, Struct } from "effect";

import {
  Guarded,
  guard,
  memberWorkspaceOf,
  membersOnlyWorkspaceOf,
} from "../../src/hosted/guard.ts";
import { Account, SignInStatus, Switcher } from "../../src/hosted/model.ts";
import { HostedRoute, workspaceRoute } from "../../src/hosted/route.ts";
import { ACME, PERSONAL, meOf } from "./support.ts";

// `guard(route, account)` says who a screen is open to from the route and the account alone
// (`spec.hosted-launch.route-guard`); whether a person may read one PRD is the server's.

const checking = Account.Checking();
const failed = Account.Failed({ error: "The server is not reachable." });
const signedOut = Account.SignedOut({
  email: "",
  isSigningIn: false,
  status: SignInStatus.Idle(),
  ways: ["email"],
});
/** Ada, whose only workspace is her personal one. */
const ada = Account.SignedIn({ me: meOf([PERSONAL]), switcher: Switcher.Closed() });

const isExplore = HostedRoute.guards.Explore;

/** What the guard says to a visitor with no account: Explore and the reader are open, the rest ask for a sign-in. */
const signedOutExpectation = (route: HostedRoute) =>
  HostedRoute.match(route, {
    Agents: () => Guarded.SignInFirst(),
    Billing: () => Guarded.SignInFirst(),
    Edit: () => Guarded.SignInFirst(),
    Explore: () => Guarded.Open(),
    History: () => Guarded.SignInFirst(),
    Home: () => Guarded.SignInFirst(),
    Invite: () => Guarded.SignInFirst(),
    Members: () => Guarded.SignInFirst(),
    Reader: () => Guarded.Open(),
    Revision: () => Guarded.SignInFirst(),
    Shared: () => Guarded.SignInFirst(),
    Workspace: () => Guarded.SignInFirst(),
  });

// One property per route variant, so a run checks every variant, each with generated parameters.
const variants: Record<string, (a: string, b: string, c: string) => HostedRoute> = {
  Agents: (a) => HostedRoute.Agents({ params: { workspace: a } }),
  Billing: (a) => HostedRoute.Billing({ params: { workspace: a } }),
  Edit: (a, b) => HostedRoute.Edit({ params: { document: b, workspace: a } }),
  Explore: () => HostedRoute.Explore(),
  History: (a, b) => HostedRoute.History({ params: { document: b, workspace: a } }),
  Home: () => HostedRoute.Home(),
  Invite: (a) => HostedRoute.Invite({ params: { token: a } }),
  Members: (a) => HostedRoute.Members({ params: { workspace: a } }),
  Reader: (a, b, c) => HostedRoute.Reader({ params: { "*": c, document: b, workspace: a } }),
  Revision: (a, b, c) =>
    HostedRoute.Revision({ params: { document: b, revision: c, workspace: a } }),
  Shared: () => HostedRoute.Shared(),
  Workspace: (a) => workspaceRoute(a),
};

Array.forEach(Record.toEntries(variants), ([name, make]) => {
  it.prop(
    `signed out, the ${name} route is ${name === "Explore" || name === "Reader" ? "open" : "a sign-in first"}`,
    [Schema.String, Schema.String, Schema.String],
    ([a, b, c]) => {
      const route = make(a, b, c);
      expect(guard(route, signedOut)).toEqual(signedOutExpectation(route));
    },
  );
});

it.prop(
  "an account that is being asked for, or could not be, is unknown at every route",
  [HostedRoute],
  ([route]) => {
    Array.forEach([checking, failed], (account) => {
      expect(guard(route, account)).toEqual(Guarded.Unknown());
    });
  },
);

it.prop(
  "signed in, only a workspace's list or settings route of a workspace that is not theirs is NotMember",
  [HostedRoute],
  ([route]) => {
    const isForeign = Option.exists(
      membersOnlyWorkspaceOf(route),
      (workspace) => workspace !== PERSONAL.id,
    );
    expect(guard(route, ada)).toEqual(
      isExplore(route) ? Guarded.Open() : isForeign ? Guarded.NotMember() : Guarded.Allowed(),
    );
  },
);

it.prop(
  "the workspace's own list and settings routes are allowed to a member, and no other person's are",
  [Schema.String],
  ([other]) => {
    const own = [PERSONAL.id, ACME.id];
    const member = Account.SignedIn({
      me: meOf([PERSONAL, ACME]),
      switcher: Switcher.Closed(),
    });
    Array.forEach(own, (workspace) => {
      Array.forEach(
        [
          workspaceRoute(workspace),
          HostedRoute.Members({ params: { workspace } }),
          HostedRoute.Agents({ params: { workspace } }),
          HostedRoute.Billing({ params: { workspace } }),
        ],
        (route) => {
          expect(guard(route, member)).toEqual(Guarded.Allowed());
          expect(Option.map(memberWorkspaceOf(route, member), ({ id }) => id)).toEqual(
            Option.some(workspace),
          );
        },
      );
    });
    // A workspace the person is not in, however it is spelled, is not theirs.
    const foreign = Array.contains(own, other) ? `${other}-x` : other;
    Array.forEach(
      [
        workspaceRoute(foreign),
        HostedRoute.Members({ params: { workspace: foreign } }),
        HostedRoute.Agents({ params: { workspace: foreign } }),
        HostedRoute.Billing({ params: { workspace: foreign } }),
      ],
      (route) => {
        expect(guard(route, member)).toEqual(Guarded.NotMember());
        expect(memberWorkspaceOf(route, member)).toEqual(Option.none());
      },
    );
  },
);

it.prop(
  "a document route is allowed to a person signed in, whatever workspace it names, since a guest can open one",
  [Schema.String, Schema.String],
  ([workspace, document]) => {
    const params = { document, workspace };
    Array.forEach(
      [
        HostedRoute.Reader({ params: Struct.assign(params, { "*": "" }) }),
        HostedRoute.Edit({ params }),
        HostedRoute.History({ params }),
        HostedRoute.Revision({ params: Struct.assign(params, { revision: "rev_aaaaaaaaaaaa" }) }),
      ],
      (route) => {
        expect(guard(route, ada)).toEqual(Guarded.Allowed());
      },
    );
  },
);
