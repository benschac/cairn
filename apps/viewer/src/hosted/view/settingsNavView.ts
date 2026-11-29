import type { Html } from "@effect/ui/html";

import type { Message } from "../../message.ts";
import { agentsRoute, billingRoute, membersRoute, pathOfRoute, workspaceRoute } from "../route.ts";

/** The settings page a screen is: the one its tab marks as the current one. */
export type SettingsPage = "agents" | "billing" | "members";

const tabView = (h: Html.H<Message>, label: string, path: string, isCurrent: boolean) =>
  h.a
    .class("btn")
    .attr("href", path)
    .attr("aria-current", isCurrent ? "page" : undefined)
    .children(label);

/**
 * The strip every workspace settings page opens with: the workspace's PRDs, and a tab for each
 * settings page. A page added later adds a tab here and a route in `route.ts`.
 */
export const settingsNavView = (
  h: Html.H<Message>,
  workspace: { readonly id: string; readonly name: string },
  current: SettingsPage,
) =>
  h.nav
    .attr("aria-label", "Settings")
    .attr("data-settings-nav", "")
    .children(
      h.a
        .attr("href", pathOfRoute(workspaceRoute(workspace.id)))
        .children(`${workspace.name}'s PRDs`),
      tabView(h, "Members", pathOfRoute(membersRoute(workspace.id)), current === "members"),
      tabView(h, "Agents", pathOfRoute(agentsRoute(workspace.id)), current === "agents"),
      tabView(h, "Billing", pathOfRoute(billingRoute(workspace.id)), current === "billing"),
    );

/** What a settings page says to a person the workspace does not show to: a guest, or someone who is not in it. */
export const unavailableView = (h: Html.H<Message>, screen: string) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", screen)
    .attr("data-unavailable", "")
    .children(h.h2.children("Not available"));
