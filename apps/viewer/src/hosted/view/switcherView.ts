import type { Me, MyWorkspace } from "@cairn/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Array, Option } from "effect";

import { disclosureView } from "../../effect-ui/controls.ts";
import { hostedMessage, type Message } from "../../message.ts";
import { HostedMessage } from "../message.ts";
import { Switcher } from "../model.ts";
import { HostedRoute, workspaceOf } from "../route.ts";

const NEW_WORKSPACE_FIELD_ID = "new-workspace-name";

const SHARED_NAME = "Shared with you";

/** The workspace the screen is in: the one its address names, else the person's personal one. */
const currentOf = (me: Me, maybeRoute: Option.Option<HostedRoute>): Option.Option<MyWorkspace> =>
  Option.match(Option.flatMap(maybeRoute, workspaceOf), {
    onNone: () => Array.findFirst(me.workspaces, (workspace) => workspace.kind === "personal"),
    onSome: (id) => Array.findFirst(me.workspaces, (workspace) => workspace.id === id),
  });

/** What the switcher's button reads: the current workspace, or "Shared with you" on that screen. */
const buttonTextOf = (me: Me, maybeRoute: Option.Option<HostedRoute>): string =>
  Option.exists(maybeRoute, HostedRoute.guards.Shared)
    ? SHARED_NAME
    : Option.match(currentOf(me, maybeRoute), {
        onNone: () => "Workspaces",
        onSome: (workspace) => workspace.name,
      });

const workspaceRowView = (h: Html.H<Message>, workspace: MyWorkspace, isCurrent: boolean) =>
  h.li.key(workspace.id).children(
    h.button
      .class("row")
      .attr("type", "button")
      .attr("data-workspace", workspace.id)
      .attr("aria-current", isCurrent ? "true" : undefined)
      .on("click", hostedMessage(HostedMessage.ClickedWorkspace({ id: workspace.id })))
      .children(h.span.class("row-title").children(workspace.name)),
  );

/** The name of a new team workspace, asked for in the switcher. */
const namingView = (
  h: Html.H<Message>,
  naming: {
    readonly isCreating: boolean;
    readonly maybeError: Option.Option<string>;
    readonly name: string;
  },
) =>
  h.form
    .class("field")
    .attr("data-new-workspace", "")
    .on("submit", hostedMessage(HostedMessage.SubmittedWorkspaceName()))
    .children(
      h.label.attr("for", NEW_WORKSPACE_FIELD_ID).children("Workspace name"),
      h.input
        .id(NEW_WORKSPACE_FIELD_ID)
        .attr("type", "text")
        .attr("autocomplete", "off")
        .attr("autofocus", "")
        .value(naming.name)
        .disabled(naming.isCreating)
        .on("input", ({ value }) =>
          hostedMessage(HostedMessage.ChangedWorkspaceName({ name: value })),
        ),
      Option.getOrUndefined(
        Option.map(naming.maybeError, (error) => h.p.attr("role", "alert").children(error)),
      ),
      h.div
        .class("switcher-actions")
        .children(
          h.button
            .class("btn")
            .attr("type", "submit")
            .disabled(naming.isCreating)
            .children("Create"),
          h.button
            .class("btn")
            .attr("type", "button")
            .disabled(naming.isCreating)
            .on("click", hostedMessage(HostedMessage.ClickedCancelNewWorkspace()))
            .children("Cancel"),
        ),
    );

const panelContentView = (
  h: Html.H<Message>,
  me: Me,
  maybeRoute: Option.Option<HostedRoute>,
  switcher: Switcher,
) => {
  const current = Option.map(currentOf(me, maybeRoute), (workspace) => workspace.id);
  const isShared = Option.exists(maybeRoute, HostedRoute.guards.Shared);
  return [
    h.ul.children(
      Array.map(me.workspaces, (workspace) =>
        workspaceRowView(h, workspace, !isShared && Option.contains(current, workspace.id)),
      ),
      h.li.children(
        h.button
          .class("row")
          .attr("type", "button")
          .attr("data-shared", "")
          .attr("aria-current", isShared ? "true" : undefined)
          .on("click", hostedMessage(HostedMessage.ClickedSharedWithYou()))
          .children(h.span.class("row-title").children(SHARED_NAME)),
      ),
    ),
    Switcher.match(switcher, {
      Closed: () => null,
      Listing: () =>
        h.button
          .class("row")
          .attr("type", "button")
          .attr("data-new-team", "")
          .on("click", hostedMessage(HostedMessage.ClickedNewTeamWorkspace()))
          .children(h.span.class("row-title").children("New team workspace…")),
      Naming: (naming) => namingView(h, naming),
    }),
  ];
};

/**
 * The workspace switcher in the top bar: a disclosure whose button names the current workspace and
 * whose panel lists the personal workspace, each team workspace, "Shared with you" and "New team
 * workspace…", which asks for a name.
 */
export const switcherView = (
  h: Html.H<Message>,
  me: Me,
  maybeRoute: Option.Option<HostedRoute>,
  switcher: Switcher,
) =>
  h.div
    .class("switcher")
    .attr("data-switcher", "")
    .children(
      disclosureView(h, {
        id: "workspace-switcher",
        isOpen: !Switcher.guards.Closed(switcher),
        onToggle: () => hostedMessage(HostedMessage.ClickedSwitcher()),
        view: ({ button, panel }) => [
          button(h.button.class("btn")).children(buttonTextOf(me, maybeRoute)),
          Switcher.guards.Closed(switcher)
            ? null
            : panel(h.div.class("switcher-panel")).children(
                panelContentView(h, me, maybeRoute, switcher),
              ),
        ],
      }),
    );
