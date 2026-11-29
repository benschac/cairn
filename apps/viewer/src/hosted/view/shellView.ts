import type { Me } from "@prddd/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Array, Option } from "effect";

import type { Message } from "../../message.ts";
import type { Model } from "../../model.ts";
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

const workspaceView = (h: Html.H<Message>, me: Me, id: string, hosted: HostedModel) =>
  Option.match(
    Array.findFirst(me.workspaces, (workspace) => workspace.id === id),
    {
      onNone: () =>
        placeholderView(
          h,
          "workspace-missing",
          "No such workspace",
          "That workspace is not one of yours.",
        ),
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

/** What the page shows under the top bar, for the account as it stands. */
const screenView = (h: Html.H<Message>, model: Model, hosted: HostedModel) =>
  Account.match(hosted.account, {
    Checking: () =>
      h.p
        .class("hosted-screen")
        .attr("role", "status")
        .attr("data-loading", "")
        .children("Checking who is signed in..."),
    Failed: ({ error }) => h.p.class("hosted-screen").attr("role", "alert").children(error),
    SignedIn: ({ me }) =>
      Option.match(hosted.maybeRoute, {
        onNone: () =>
          placeholderView(h, "not-found", "Not found", "There is nothing at this address."),
        onSome: (route) =>
          Option.getOrElse(noAccessView(h, hosted, route), () =>
            routeView(h, model, me, hosted, route),
          ),
      }),
    // Public discovery is the one screen a person can open without signing in.
    SignedOut: (account) =>
      Option.exists(hosted.maybeRoute, HostedRoute.guards.Explore)
        ? [exploreView(h), h.a.attr("href", "/").attr("data-sign-in-link", "").children("Sign in")]
        : Option.exists(hosted.maybeRoute, HostedRoute.guards.Invite)
          ? [inviteSignInNoteView(h), signInView(h, account)]
          : signInView(h, account),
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
