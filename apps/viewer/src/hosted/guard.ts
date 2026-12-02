import type { MyWorkspace } from "@prddd/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Array, Option } from "effect";

import { Account } from "./model.ts";
import { HostedRoute } from "./route.ts";

/**
 * Who a hosted screen is open to, decided from the route and the account alone
 * (`spec.hosted-launch.route-guard`). Whether a person may read, comment on or change one PRD is
 * not here: the server answers that, and the viewer learns it from the `access` it sends.
 */
export const Guarded = UiSchema.TaggedEnum({
  /** A person signed in, who may open the route. */
  Allowed: {},
  /** A signed-in person's route of a workspace that is not in `me.workspaces`. */
  NotMember: {},
  /** Anyone's route: public discovery, and the reader for a person who is signed out. */
  Open: {},
  /** A signed-out person's route that needs an account. */
  SignInFirst: {},
  /** The account is still being asked for, or could not be reached. */
  Unknown: {},
});
export type Guarded = typeof Guarded.Type;

/**
 * The workspace a route is only for the members of: its PRD list and its settings pages. A
 * document route is not here, since a guest of one PRD may open it without belonging to the
 * workspace.
 */
export const membersOnlyWorkspaceOf = (route: HostedRoute): Option.Option<string> =>
  HostedRoute.match(route, {
    Agents: ({ params }) => Option.some(params.workspace),
    Billing: ({ params }) => Option.some(params.workspace),
    Edit: () => Option.none(),
    Explore: () => Option.none(),
    History: () => Option.none(),
    Home: () => Option.none(),
    Invite: () => Option.none(),
    Members: ({ params }) => Option.some(params.workspace),
    Reader: () => Option.none(),
    Revision: () => Option.none(),
    Shared: () => Option.none(),
    Workspace: ({ params }) => Option.some(params.workspace),
  });

/** What `route` is, for `account`: the one place the shell and the loaders ask. */
export const guard = (route: HostedRoute, account: Account): Guarded =>
  Account.match(account, {
    Checking: () => Guarded.Unknown(),
    Failed: () => Guarded.Unknown(),
    SignedIn: ({ me }) =>
      HostedRoute.guards.Explore(route)
        ? Guarded.Open()
        : Option.exists(
              membersOnlyWorkspaceOf(route),
              (id) => !Array.some(me.workspaces, (workspace) => workspace.id === id),
            )
          ? Guarded.NotMember()
          : Guarded.Allowed(),
    SignedOut: () =>
      HostedRoute.guards.Explore(route) || HostedRoute.guards.Reader(route)
        ? Guarded.Open()
        : Guarded.SignInFirst(),
  });

/** Whether the route's data is asked for: a screen open to anyone, or one for a person who may open it. */
export const isReadable = (guarded: Guarded): boolean =>
  Guarded.guards.Open(guarded) || Guarded.guards.Allowed(guarded);

/** Whether the screen the address names is open to a visitor, which signed in or not, is anyone's. */
export const isOpenAt = (maybeRoute: Option.Option<HostedRoute>, account: Account): boolean =>
  Option.exists(maybeRoute, (route) => Guarded.guards.Open(guard(route, account)));

/** The workspace of `account` that a members-only route names, once the guard lets the person in. */
export const memberWorkspaceOf = (
  route: HostedRoute,
  account: Account,
): Option.Option<MyWorkspace> =>
  Option.flatMap(
    Option.filter(membersOnlyWorkspaceOf(route), () =>
      Guarded.guards.Allowed(guard(route, account)),
    ),
    (id) =>
      Option.flatMap(Option.liftPredicate(account, Account.guards.SignedIn), ({ me }) =>
        Array.findFirst(me.workspaces, (workspace) => workspace.id === id),
      ),
  );
