import type { Me } from "@prddd/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Array, Option } from "effect";

import { hostedMessage, type Message } from "../../message.ts";
import type { Model } from "../../model.ts";
import { Guarded, guard } from "../guard.ts";
import { HostedMessage } from "../message.ts";
import { Account, type HostedModel } from "../model.ts";
import { HostedRoute } from "../route.ts";
import { documentListView } from "./documentListView.ts";
import { agentsScreenView } from "./agentsView.ts";
import { billingScreenView } from "./billingView.ts";
import { documentScreenView } from "./documentView.ts";
import { invitationScreenView, inviteSignInNoteView } from "./invitationView.ts";
import { membersScreenView } from "./membersView.ts";
import { editorScreenView } from "./editorView.ts";
import { historyScreenView, revisionScreenView } from "./historyView.ts";
import { noAccessView } from "./liveView.ts";
import { signInView } from "./signInView.ts";
import { topbarView } from "./topbarView.ts";

/**
 * A screen that is not built yet: its name, and one sentence. The routes the hosted build
 * names (`hosted/route.ts`) each draw one of these until the task that builds the screen replaces it.
 */
const placeholderView = (h: Html.H<Message>, screen: string, title: string, text: string) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", screen)
    .attr("data-placeholder", "")
    .children(h.h2.children(title), h.p.children(text));

/** Public discovery, which anyone can open, signed in or not. */
const exploreView = (h: Html.H<Message>) =>
  placeholderView(h, "explore", "Explore", "Public PRDs are not listed here yet.");

/** The documents shared with the person, which are theirs to open without belonging to the workspace. */
const sharedView = (h: Html.H<Message>, me: Me) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", "shared")
    .children(
      h.h2.children("Shared with you"),
      Array.match(me.sharedWithMe, {
        onEmpty: () => h.p.children("Nothing has been shared with you."),
        onNonEmpty: (documents) =>
          h.ul.children(
            Array.map(documents, (document) =>
              h.li.key(document.id).children(`${document.title} in ${document.workspaceName}`),
            ),
          ),
      }),
    );

/** What a person is told of a workspace that is not in their list. */
const notYoursView = (h: Html.H<Message>) =>
  placeholderView(
    h,
    "workspace-missing",
    "No such workspace",
    "That workspace is not one of yours.",
  );

const workspaceView = (h: Html.H<Message>, me: Me, id: string, hosted: HostedModel) =>
  Option.match(
    Array.findFirst(me.workspaces, (workspace) => workspace.id === id),
    {
      onNone: () => notYoursView(h),
      onSome: (workspace) => documentListView(h, workspace, hosted.documents),
    },
  );

/** The screen of a route, for a signed-in person. */
const routeView = (
  h: Html.H<Message>,
  model: Model,
  me: Me,
  hosted: HostedModel,
  route: HostedRoute,
) =>
  HostedRoute.match(route, {
    Agents: ({ params }) => agentsScreenView(h, me, params.workspace, hosted.settings.agents),
    Billing: ({ params }) => billingScreenView(h, me, params.workspace, hosted.billing),
    Edit: () => editorScreenView(h, hosted),
    Explore: () => exploreView(h),
    History: () => historyScreenView(h, hosted),
    Home: () => placeholderView(h, "home", "Workspaces", "You have no workspace to open yet."),
    Invite: () => invitationScreenView(h, hosted.settings.invitation),
    Members: ({ params }) => membersScreenView(h, me, params.workspace, hosted.settings.members),
    Reader: () => documentScreenView(h, model, hosted),
    Revision: () => revisionScreenView(h, model, hosted),
    Shared: () => sharedView(h, me),
    Workspace: ({ params }) => workspaceView(h, me, params.workspace, hosted),
  });

/** What the shell shows until the account is known: that it is being asked for, or why it could not be. */
const unknownView = (h: Html.H<Message>, account: Account) =>
  Account.match(account, {
    Checking: () =>
      h.p
        .class("hosted-screen")
        .attr("role", "status")
        .attr("data-loading", "")
        .children("Checking who is signed in..."),
    Failed: ({ error }) => h.p.class("hosted-screen").attr("role", "alert").children(error),
    SignedIn: () => null,
    SignedOut: () => null,
  });

/** The sign-in screen, for a signed-out person; there is none to draw for anyone else. */
const signInOf = (h: Html.H<Message>, account: Account) =>
  Account.guards.SignedOut(account) ? signInView(h, account) : null;

/**
 * A screen anyone may open: public discovery, and the reader of a signed-out visitor. "Sign in"
 * in the top bar draws the sign-in screen in its place, at the same address, with "Back".
 */
const openView = (h: Html.H<Message>, model: Model, hosted: HostedModel, route: HostedRoute) =>
  Account.guards.SignedOut(hosted.account) && hosted.account.isSigningIn
    ? // The screen mark keeps the server's article hidden, as the reader's does.
      h.div
        .attr("data-screen", "sign-in")
        .children(
          signInView(h, hosted.account),
          h.button
            .class("btn")
            .attr("type", "button")
            .attr("data-back-from-sign-in", "")
            .on("click", hostedMessage(HostedMessage.ClickedBackFromSignIn()))
            .children("Back"),
        )
    : HostedRoute.guards.Reader(route)
      ? documentScreenView(h, model, hosted)
      : exploreView(h);

/** What the page shows under the top bar for a route, as the guard says who may open it. */
const guardedView = (h: Html.H<Message>, model: Model, hosted: HostedModel, route: HostedRoute) =>
  Guarded.match(guard(route, hosted.account), {
    Allowed: () =>
      Account.match(hosted.account, {
        Checking: () => null,
        Failed: () => null,
        SignedIn: ({ me }) =>
          Option.getOrElse(noAccessView(h, hosted, route), () =>
            routeView(h, model, me, hosted, route),
          ),
        SignedOut: () => null,
      }),
    NotMember: () => notYoursView(h),
    Open: () => openView(h, model, hosted, route),
    // The address stays; the sign-in link and the provider's return come back to it.
    SignInFirst: () =>
      HostedRoute.guards.Invite(route)
        ? [inviteSignInNoteView(h), signInOf(h, hosted.account)]
        : signInOf(h, hosted.account),
    Unknown: () => unknownView(h, hosted.account),
  });

/** What the page shows under the top bar, for the account as it stands. */
const screenView = (h: Html.H<Message>, model: Model, hosted: HostedModel) =>
  Option.match(hosted.maybeRoute, {
    onNone: () =>
      Account.match(hosted.account, {
        Checking: (account) => unknownView(h, account),
        Failed: (account) => unknownView(h, account),
        SignedIn: () =>
          placeholderView(h, "not-found", "Not found", "There is nothing at this address."),
        SignedOut: (account) => signInView(h, account),
      }),
    onSome: (route) => guardedView(h, model, hosted, route),
  });

/**
 * The hosted build's whole view: its top bar over the screen of the account and the route. The
 * demo's plan is never drawn here.
 */
export const hostedView = (h: Html.H<Message>, model: Model, hosted: HostedModel) =>
  h.main
    .class("hosted")
    .attr("data-hosted", "")
    .children(topbarView(h, hosted), screenView(h, model, hosted));
