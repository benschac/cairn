import type { Me, MyWorkspace } from "@prddd/contract/hosted";
import { DateTime } from "effect";
import type { Html } from "@effect/ui/html";
import { Array, Option, Predicate, String } from "effect";

import type { Message } from "../../message.ts";
import {
  AGENT_ACTIONS,
  AgentForm,
  AgentsLoad,
  AgentsNotice,
  SettingsMessage,
  mayRevokeAgent,
  type AgentAction,
  type AgentsModel,
  type Fleet,
} from "../settings.ts";
import { settingsMessage } from "../settingsUpdate.ts";
import { settingsNavView, unavailableView } from "./settingsNavView.ts";

const NAME_FIELD_ID = "agent-name";

/** What the page says of a new agent's token, which is shown here and nowhere else. */
export const GATES_NOTE = "Agents cannot approve gates.";

const SAFE_WORD = /^[A-Za-z0-9._-]+$/u;

/**
 * `name` as one argument of a POSIX shell: as it is when every character is plain, else in single
 * quotes, each quote inside it written as `'\\''`. The name is the person's text, pasted into a terminal.
 */
export const shellQuoted = (name: string): string =>
  SAFE_WORD.test(name) ? name : `'${String.replaceAll("'", "'\\''")(name)}'`;

/**
 * The command that makes the agent from a terminal: its name, and `--actions` with the ones beyond
 * reading, which `prd connect agent` gives when the flag is left out.
 */
export const connectCommandOf = (agent: {
  readonly name: string;
  readonly scope: { readonly actions: ReadonlyArray<AgentAction> };
}): string => {
  const extra = Array.filter(agent.scope.actions, (action) => action !== "read");
  return Array.match(extra, {
    onEmpty: () => `prd connect agent ${shellQuoted(agent.name)}`,
    onNonEmpty: (actions) =>
      `prd connect agent ${shellQuoted(agent.name)} --actions ${Array.join(actions, ",")}`,
  });
};

/** What an action lets an agent do, as the form and the list say it. */
const ACTION_TEXT: Record<AgentAction, string> = {
  comment: "comment",
  progress: "post progress",
  read: "read",
};

const nameOfUser = (fleet: Fleet, me: Me, userId: string): string =>
  userId === me.user.id
    ? "you"
    : Option.match(
        Array.findFirst(fleet.members, (member) => member.userId === userId),
        {
          onNone: () => userId,
          onSome: (member) => member.name,
        },
      );

const titleOfDocument = (fleet: Fleet, id: string): string =>
  Option.match(
    Array.findFirst(fleet.documents, (document) => document.id === id),
    {
      onNone: () => id,
      onSome: (document) => document.title,
    },
  );

/** What an agent acts on and may do there. */
const scopeText = (fleet: Fleet, agent: Fleet["agents"][number]): string =>
  `${Array.join(
    Array.map(agent.scope.documents, (id) => titleOfDocument(fleet, id)),
    ", ",
  )}: ${Array.join(
    Array.map(agent.scope.actions, (action) => ACTION_TEXT[action]),
    ", ",
  )}`;

const agentRowView = (
  h: Html.H<Message>,
  me: Me,
  workspace: MyWorkspace,
  agents: AgentsModel,
  fleet: Fleet,
  agent: Fleet["agents"][number],
) => {
  const isRevoked = Predicate.isNotNull(agent.revokedAt);
  const mayRevoke = mayRevokeAgent({ role: workspace.role, userId: me.user.id }, agent);
  return h.li
    .key(agent.id)
    .class("row")
    .attr("data-agent", agent.id)
    .children(
      h.span.class("row-title").children(agent.name),
      h.span.attr("data-agent-for", "").children(`Acts for ${nameOfUser(fleet, me, agent.for)}`),
      h.span.attr("data-agent-scope", "").children(scopeText(fleet, agent)),
      h.span
        .attr("data-agent-last-used", "")
        .children(
          Predicate.isNull(agent.lastUsedAt)
            ? "Never used"
            : `Last used ${DateTime.formatIsoDateUtc(agent.lastUsedAt)}`,
        ),
      isRevoked
        ? h.span.attr("data-agent-revoked", "").children("Revoked")
        : mayRevoke
          ? h.button
              .class("btn")
              .attr("type", "button")
              .attr("aria-label", `Revoke ${agent.name}`)
              .disabled(AgentsNotice.guards.Working(agents.notice))
              .on("click", settingsMessage(SettingsMessage.ClickedRevokeAgent({ id: agent.id })))
              .children("Revoke")
          : null,
    );
};

const checkboxView = (
  h: Html.H<Message>,
  id: string,
  label: string,
  isChecked: boolean,
  isDisabled: boolean,
  message: Message,
) =>
  h.div
    .class("field")
    .children(
      h.input
        .id(id)
        .attr("type", "checkbox")
        .checked(isChecked)
        .disabled(isDisabled)
        .on("change", message),
      h.label.attr("for", id).children(label),
    );

/** "New agent": a name, the PRDs it may act on, and its actions. */
const formView = (
  h: Html.H<Message>,
  fleet: Fleet,
  form: Extract<AgentForm, { readonly _tag: "Filling" }>,
) => {
  const isValid =
    String.isNonEmpty(String.trim(form.name)) &&
    Array.isReadonlyArrayNonEmpty(form.documents) &&
    Array.isReadonlyArrayNonEmpty(form.actions);
  return h.form
    .class("panel")
    .attr("data-new-agent", "")
    .on("submit", settingsMessage(SettingsMessage.SubmittedNewAgent()))
    .children(
      h.div.class("field").children(
        h.label.attr("for", NAME_FIELD_ID).children("Agent name"),
        h.input
          .id(NAME_FIELD_ID)
          .attr("type", "text")
          .attr("autocomplete", "off")
          .value(form.name)
          .disabled(form.isSaving)
          .on("input", ({ value }) =>
            settingsMessage(SettingsMessage.ChangedAgentName({ name: value })),
          ),
      ),
      h.fieldset.children(
        h.legend.children("PRDs it may act on"),
        Option.match(fleet.documentsError, {
          onNone: () => null,
          onSome: (error) => h.p.attr("role", "alert").children(`The PRDs did not load: ${error}`),
        }),
        Array.match(fleet.documents, {
          onEmpty: () =>
            Option.isNone(fleet.documentsError)
              ? h.p.children("There is no PRD here that you can read.")
              : null,
          onNonEmpty: (documents) =>
            Array.map(documents, (document) =>
              checkboxView(
                h,
                `agent-document-${document.id}`,
                document.title,
                Array.contains(form.documents, document.id),
                form.isSaving,
                settingsMessage(SettingsMessage.ToggledAgentDocument({ id: document.id })),
              ),
            ),
        }),
      ),
      h.fieldset.children(
        h.legend.children("Actions"),
        Array.map(AGENT_ACTIONS, (action) =>
          checkboxView(
            h,
            `agent-action-${action}`,
            String.capitalize(ACTION_TEXT[action]),
            Array.contains(form.actions, action),
            form.isSaving,
            settingsMessage(SettingsMessage.ToggledAgentAction({ action })),
          ),
        ),
      ),
      Option.getOrUndefined(
        Option.map(form.maybeError, (error) => h.p.attr("role", "alert").children(error)),
      ),
      h.button
        .class("btn")
        .attr("type", "submit")
        .disabled(form.isSaving || !isValid)
        .children("Create agent"),
      h.button
        .class("btn")
        .attr("type", "button")
        .disabled(form.isSaving)
        .on("click", settingsMessage(SettingsMessage.ClickedCancelNewAgent()))
        .children("Cancel"),
    );
};

/**
 * The token the server made, once, with how to hand it to an agent. It is read from the Model while
 * the person is on this page and from nowhere after: "Done", or any other screen, ends it.
 */
const tokenView = (h: Html.H<Message>, created: Extract<AgentForm, { readonly _tag: "Created" }>) =>
  h.section
    .class("panel")
    .attr("data-agent-token-panel", "")
    .attr("aria-label", `Token of ${created.agent.name}`)
    .children(
      h.h3.children(`${created.agent.name} is ready`),
      h.p.children("Copy this token now. It is shown once and cannot be shown again."),
      h.code.attr("data-agent-token", "").children(created.token),
      h.p.children(
        "Give it to the agent as PRDDD_AGENT_TOKEN, with PRDDD_AGENT_ORIGIN set to this site's address. To make an agent from a terminal instead, run:",
      ),
      h.code.attr("data-agent-command", "").children(connectCommandOf(created.agent)),
      h.p.attr("data-gates-note", "").children(GATES_NOTE),
      h.button
        .class("btn")
        .attr("type", "button")
        .on("click", settingsMessage(SettingsMessage.ClickedDoneWithToken()))
        .children("Done"),
    );

const noticeView = (h: Html.H<Message>, notice: AgentsNotice) =>
  AgentsNotice.match(notice, {
    Idle: () => null,
    Refused: ({ message }) =>
      h.div
        .attr("data-refused", "")
        .children(
          h.p.attr("role", "alert").children(message),
          h.button
            .class("btn")
            .attr("type", "button")
            .on("click", settingsMessage(SettingsMessage.ClickedDismissAgentsNotice()))
            .children("Dismiss"),
        ),
    Working: ({ label }) => h.p.attr("role", "status").attr("data-working", "").children(label),
  });

const listedView = (
  h: Html.H<Message>,
  me: Me,
  workspace: MyWorkspace,
  agents: AgentsModel,
  fleet: Fleet,
) => [
  h.p.children(
    workspace.role === "member"
      ? "The agents you made, each acting for you."
      : "Every agent in this workspace, and the person each acts for.",
  ),
  noticeView(h, agents.notice),
  AgentForm.match(agents.form, {
    Closed: () =>
      h.button
        .class("btn")
        .attr("type", "button")
        .on("click", settingsMessage(SettingsMessage.ClickedNewAgent()))
        .children("New agent"),
    Created: (created) => tokenView(h, created),
    Filling: (form) => formView(h, fleet, form),
  }),
  Array.match(fleet.agents, {
    onEmpty: () => h.p.attr("data-no-agents", "").children("No agent has been made yet."),
    onNonEmpty: (listed) =>
      h.ul
        .attr("data-agents", "")
        .children(
          Array.map(listed, (agent) => agentRowView(h, me, workspace, agents, fleet, agent)),
        ),
  }),
];

/**
 * `/settings/w/<ws>/agents`: the person's agents, or every agent for an admin or owner, each with
 * the person it acts for, its scope, its last use and "Revoke"; and "New agent", which asks for a
 * name, the PRDs and the actions, and shows the token once.
 */
export const agentsScreenView = (h: Html.H<Message>, me: Me, id: string, agents: AgentsModel) =>
  Option.match(
    Array.findFirst(me.workspaces, (workspace) => workspace.id === id),
    {
      onNone: () => unavailableView(h, "agents"),
      onSome: (workspace) =>
        AgentsLoad.guards.Unavailable(agents.load)
          ? unavailableView(h, "agents")
          : h.section
              .class("hosted-screen")
              .attr("data-screen", "agents")
              .children(
                h.h2.children("Agents"),
                settingsNavView(h, workspace, "agents"),
                AgentsLoad.match(agents.load, {
                  Failed: ({ error }) =>
                    h.p.attr("role", "alert").children(`The agents did not load: ${error}`),
                  Idle: () => null,
                  Listed: ({ fleet }) => listedView(h, me, workspace, agents, fleet),
                  Loading: () =>
                    h.p
                      .attr("role", "status")
                      .attr("data-loading", "")
                      .children("Loading the agents..."),
                  Unavailable: () => null,
                }),
              ),
    },
  );
