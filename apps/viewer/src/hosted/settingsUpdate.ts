import { Role } from "@cairn/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Number, Option, Result, Schema, String } from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import { LoadUrl } from "../route.ts";
import type { Return } from "../update.ts";
import {
  NOT_FOUND,
  acceptInvitation,
  changeMemberRole,
  createAgent,
  fetchAgents,
  fetchDocuments,
  fetchEntitlements,
  fetchInvitation,
  fetchMembers,
  inviteMember,
  removeMember,
  revokeAgent,
  revokeInvitation,
} from "./api.ts";
import { readerRoute } from "./documents.ts";
import { HostedMessage } from "./message.ts";
import { Account, type HostedModel } from "./model.ts";
import { HostedRoute, pathOfRoute, workspaceRoute } from "./route.ts";
import {
  AGENT_ACTIONS,
  AgentAction,
  AgentForm,
  AgentsLoad,
  AgentsNotice,
  InvitationScreen,
  InviteRole,
  MembersAction,
  MembersLoad,
  SettingsMessage,
  managesMembers,
  mayChangeMember,
  mayRevokeAgent,
  rolesGivenBy,
  type AgentsModel,
  type Fleet,
  type InvitationOffer,
  type MembersModel,
  type Rejection,
  type Roster,
  type SettingsModel,
} from "./settings.ts";

// WHAT THE SETTINGS SCREENS AND THE INVITATION PAGE DO. `update.ts` calls `settingsEntered` when a
// route opens and `settingsUpdated` for each `SettingsMessage`; nothing else of it is shared.

/** A fact of the settings screens or the invitation page, as the hosted Message that carries it. */
export const settingsMessage = (message: SettingsMessage) =>
  hostedMessage(HostedMessage.Settings({ message }));

type Commands = NonNullable<Return["commands"]>;

// COMMANDS

/** Asks for the workspace's members, and for a manager its entitlements, which the invite note reads. */
export const LoadMembers = Command.make(
  "LoadMembers",
  { args: { isManager: Schema.Boolean, workspace: Schema.String }, mode: "switch" },
  ({ isManager, workspace }) =>
    Effect.all(
      {
        entitlements: isManager ? Effect.option(fetchEntitlements(workspace)) : Effect.succeedNone,
        reply: fetchMembers(workspace),
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(({ entitlements, reply }) => ({
        entitlements,
        invitations: Option.getOrElse(Option.fromUndefinedOr(reply.invitations), () => []),
        members: reply.members,
      })),
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledLoadMembers({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks for an invitation by email. */
export const InviteMember = Command.make(
  "InviteMember",
  { args: { email: Schema.String, role: InviteRole, workspace: Schema.String } },
  ({ email, role, workspace }) =>
    inviteMember(workspace, email, role).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledInviteMember({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Revokes a pending invitation. */
export const RevokeInvitation = Command.make(
  "RevokeInvitation",
  { args: { id: Schema.String, workspace: Schema.String } },
  ({ id, workspace }) =>
    revokeInvitation(workspace, id).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledRevokeInvitation({ id, result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Changes a member's role. */
export const ChangeMemberRole = Command.make(
  "ChangeMemberRole",
  { args: { role: Role, userId: Schema.String, workspace: Schema.String } },
  ({ role, userId, workspace }) =>
    changeMemberRole(workspace, userId, role).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledChangeMemberRole({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Removes a member from the workspace. */
export const RemoveMember = Command.make(
  "RemoveMember",
  { args: { userId: Schema.String, workspace: Schema.String } },
  ({ userId, workspace }) =>
    removeMember(workspace, userId).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledRemoveMember({ result, userId, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/**
 * Asks for the agents the person may see, the PRDs a new one may act on, and the members, whose
 * names the list shows beside the person each agent acts for. A members list that does not arrive
 * leaves the IDs.
 */
export const LoadAgents = Command.make(
  "LoadAgents",
  { args: { workspace: Schema.String }, mode: "switch" },
  ({ workspace }) =>
    Effect.all(
      {
        agents: fetchAgents(workspace),
        documents: Effect.result(fetchDocuments(workspace, "")),
        members: fetchMembers(workspace).pipe(
          Effect.map((reply) => reply.members),
          Effect.orElseSucceed(() => []),
        ),
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(({ agents, documents, members }) => ({
        agents,
        documents: Result.getOrElse(documents, () => []),
        documentsError: Result.match(documents, {
          onFailure: Option.some,
          onSuccess: () => Option.none<string>(),
        }),
        members,
      })),
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledLoadAgents({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks for a new agent with the scope the form holds. */
export const CreateAgent = Command.make(
  "CreateAgent",
  {
    args: {
      actions: Schema.Array(AgentAction),
      documents: Schema.Array(Schema.String),
      name: Schema.String,
      submission: Schema.Int,
      workspace: Schema.String,
    },
  },
  ({ actions, documents, name, submission, workspace }) =>
    createAgent(workspace, { actions, documents, name }).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledCreateAgent({ result, submission, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Revokes an agent's credential. */
export const RevokeAgent = Command.make(
  "RevokeAgent",
  { args: { id: Schema.String, workspace: Schema.String } },
  ({ id, workspace }) =>
    revokeAgent(workspace, id).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledRevokeAgent({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks what an invitation grants. */
export const LoadInvitation = Command.make(
  "LoadInvitation",
  { args: { token: Schema.String }, mode: "switch" },
  ({ token }) =>
    fetchInvitation(token).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledLoadInvitation({ result, token })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Accepts an invitation for the person who is signed in. */
export const AcceptInvitation = Command.make(
  "AcceptInvitation",
  { args: { token: Schema.String } },
  ({ token }) =>
    acceptInvitation(token).pipe(
      Effect.result,
      Effect.map((result) =>
        settingsMessage(SettingsMessage.SettledAcceptInvitation({ result, token })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

// THE LIMIT

/** The note an invitation would meet: the workspace's seats are all taken, with the plan's count. */
export const memberLimitOf = (roster: Roster): Option.Option<MembersAction> =>
  Option.flatMap(roster.entitlements, ({ limits, plan, usage }) =>
    Option.flatMap(Option.fromNullOr(limits.members), (allowed) => {
      const used = Option.getOrElse(Option.fromUndefinedOr(usage.members), () => 0);
      return Number.isGreaterThanOrEqualTo(used, allowed)
        ? Option.some(MembersAction.Limited({ allowed, plan, used }))
        : Option.none();
    }),
  );

/** What the invite note says, such as `This workspace has 3 of 3 members on Free.`. */
export const memberLimitText = (limited: {
  readonly allowed: number;
  readonly plan: string;
  readonly used: number;
}): string =>
  `This workspace has ${limited.used} of ${limited.allowed} members on ${String.capitalize(limited.plan)}.`;

// THE ROUTES

/** Where an accepted invitation leaves the person: the workspace it joined, or the one PRD it opened. */
export const destinationOf = (offer: InvitationOffer): string =>
  pathOfRoute(
    offer.kind === "workspace"
      ? workspaceRoute(offer.workspaceId)
      : readerRoute(offer.workspaceId, { id: offer.documentId, title: offer.documentTitle }),
  );

/** The workspace a settings route is in, when the person belongs to it. */
const workspaceScreenOf = (
  hosted: HostedModel,
  maybeRoute: Option.Option<{ readonly params: { readonly workspace: string } }>,
) =>
  Option.flatMap(Option.liftPredicate(hosted.account, Account.guards.SignedIn), ({ me }) =>
    Option.flatMap(maybeRoute, (route) =>
      Option.map(
        Array.findFirst(me.workspaces, (workspace) => workspace.id === route.params.workspace),
        (workspace) => ({ me, workspace }),
      ),
    ),
  );

/** The Members page's workspace, when the address names a workspace the person belongs to. */
const membersScreenOf = (hosted: HostedModel) =>
  workspaceScreenOf(hosted, Option.filter(hosted.maybeRoute, HostedRoute.guards.Members));

/** The Agents page's workspace, when the address names a workspace the person belongs to. */
const agentsScreenOf = (hosted: HostedModel) =>
  workspaceScreenOf(hosted, Option.filter(hosted.maybeRoute, HostedRoute.guards.Agents));

/** The token of the invitation page the address names, for a signed-in person. */
const invitationScreenOf = (hosted: HostedModel) =>
  Option.flatMap(Option.liftPredicate(hosted.account, Account.guards.SignedIn), () =>
    Option.map(Option.filter(hosted.maybeRoute, HostedRoute.guards.Invite), (route) => ({
      token: route.params.token,
    })),
  );

// ENTERING A ROUTE

/**
 * What opening a route asks for. The Members and Agents pages load when the route is new or the
 * Model does not hold what it names, and so does the invitation page; every route but the Agents
 * page closes a new agent's form, so its token is gone once the person has left.
 */
export const settingsEntered = (
  settings: SettingsModel,
  account: Account,
  maybeRoute: Option.Option<HostedRoute>,
  isShown: boolean,
): { readonly commands: Commands; readonly settings: SettingsModel } => {
  const maybeSignedIn = Option.liftPredicate(account, Account.guards.SignedIn);
  const onAgents = Option.filter(maybeRoute, HostedRoute.guards.Agents);
  const workspaceOf = (
    maybeScreen: Option.Option<{ readonly params: { readonly workspace: string } }>,
  ) =>
    Option.flatMap(maybeSignedIn, ({ me }) =>
      Option.flatMap(maybeScreen, ({ params }) =>
        Array.findFirst(me.workspaces, (workspace) => workspace.id === params.workspace),
      ),
    );
  // A token is kept only on an Agents page the person can reach; an address with no such page, or
  // one of a workspace that is not theirs, closes it.
  const left: SettingsModel =
    Option.isNone(workspaceOf(onAgents)) && !AgentForm.guards.Closed(settings.agents.form)
      ? UiStruct.evolve(settings, {
          agents: (agents) => UiStruct.evolve(agents, { form: () => AgentForm.Closed() }),
        })
      : settings;
  const unchanged = { commands: [], settings: left };
  return Option.match(workspaceOf(Option.filter(maybeRoute, HostedRoute.guards.Members)), {
    onNone: () =>
      Option.match(workspaceOf(onAgents), {
        onNone: () =>
          Option.match(
            Option.flatMap(maybeSignedIn, () =>
              Option.filter(maybeRoute, HostedRoute.guards.Invite),
            ),
            {
              onNone: () => unchanged,
              onSome: ({ params }) =>
                isShown &&
                !InvitationScreen.guards.Idle(settings.invitation) &&
                settings.invitation.token === params.token
                  ? unchanged
                  : {
                      commands: [LoadInvitation.make({ token: params.token })],
                      settings: UiStruct.evolve(left, {
                        invitation: () => InvitationScreen.Loading({ token: params.token }),
                      }),
                    },
            },
          ),
        onSome: (workspace) =>
          isShown &&
          !AgentsLoad.guards.Idle(settings.agents.load) &&
          settings.agents.load.workspace === workspace.id
            ? unchanged
            : {
                commands: [LoadAgents.make({ workspace: workspace.id })],
                settings: UiStruct.evolve(left, {
                  agents: (agents) => ({
                    form: AgentForm.Closed(),
                    load: AgentsLoad.Loading({ workspace: workspace.id }),
                    notice: AgentsNotice.Idle(),
                    submission: agents.submission,
                  }),
                }),
              },
      }),
    onSome: (workspace) =>
      isShown &&
      !MembersLoad.guards.Idle(settings.members.load) &&
      settings.members.load.workspace === workspace.id
        ? unchanged
        : {
            commands: [
              LoadMembers.make({ isManager: managesMembers(workspace), workspace: workspace.id }),
            ],
            settings: UiStruct.evolve(left, {
              members: (members) =>
                UiStruct.evolve(members, {
                  action: () => MembersAction.Idle(),
                  email: () => "",
                  load: () => MembersLoad.Loading({ workspace: workspace.id }),
                  role: () => "member",
                }),
            }),
          },
  });
};

/** Asks for the roster again, so what the server holds wins over the change just made. */
const refreshMembers = (workspace: string, isManager: boolean): Commands => [
  LoadMembers.make({ isManager, workspace }),
];

// THE MODEL

const withSettings = (model: Model, hosted: HostedModel, settings: SettingsModel): Model =>
  UiStruct.evolve(model, {
    maybeHosted: () => Option.some(UiStruct.evolve(hosted, { settings: () => settings })),
  });

/** The roster of a page that has arrived for `workspace`, changed by `change`. */
const rosterChanged = (members: MembersModel, change: (roster: Roster) => Roster): MembersModel =>
  Option.match(Option.liftPredicate(members.load, MembersLoad.guards.Listed), {
    onNone: () => members,
    onSome: (listed) =>
      UiStruct.evolve(members, {
        load: () =>
          MembersLoad.Listed({ roster: change(listed.roster), workspace: listed.workspace }),
      }),
  });

/** The fleet of a page that has arrived, changed by `change`. */
const fleetChanged = (agents: AgentsModel, change: (fleet: Fleet) => Fleet): AgentsModel =>
  Option.match(Option.liftPredicate(agents.load, AgentsLoad.guards.Listed), {
    onNone: () => agents,
    onSome: (listed) =>
      UiStruct.evolve(agents, {
        load: () => AgentsLoad.Listed({ fleet: change(listed.fleet), workspace: listed.workspace }),
      }),
  });

/** What a refused load leaves: a `404` is "Not available", anything else is the API's words. */
const failedMembers = (workspace: string, refused: Rejection): MembersLoad =>
  refused.status === NOT_FOUND
    ? MembersLoad.Unavailable({ workspace })
    : MembersLoad.Failed({ error: refused.message, workspace });

const failedAgents = (workspace: string, refused: Rejection): AgentsLoad =>
  refused.status === NOT_FOUND
    ? AgentsLoad.Unavailable({ workspace })
    : AgentsLoad.Failed({ error: refused.message, workspace });

/** Whether the page holds, or is loading, what `workspace` has. */
const isMembersOf = (load: MembersLoad, workspace: string): boolean =>
  (MembersLoad.guards.Loading(load) || MembersLoad.guards.Listed(load)) &&
  load.workspace === workspace;

const isAgentsOf = (load: AgentsLoad, workspace: string): boolean =>
  (AgentsLoad.guards.Loading(load) || AgentsLoad.guards.Listed(load)) &&
  load.workspace === workspace;

/** The checkbox of `item` flipped in `items`. */
const toggled = <A>(items: ReadonlyArray<A>, item: A): ReadonlyArray<A> =>
  Array.contains(items, item)
    ? Array.filter(items, (each) => each !== item)
    : Array.append(items, item);

// THE MESSAGES

/**
 * What a Message of the settings screens or the invitation page does. A Message that no longer
 * matches what the screen holds (a late answer, a click on something no longer drawn) leaves the
 * Model as it is.
 */
export const settingsUpdated = (
  model: Model,
  hosted: HostedModel,
  message: SettingsMessage,
): Return => {
  const ignored: Return = { model };
  const { agents, invitation, members } = hosted.settings;
  const membersSet = (next: MembersModel, commands: Commands = []): Return => ({
    commands,
    model: withSettings(model, hosted, UiStruct.evolve(hosted.settings, { members: () => next })),
  });
  const agentsSet = (next: AgentsModel, commands: Commands = []): Return => ({
    commands,
    model: withSettings(model, hosted, UiStruct.evolve(hosted.settings, { agents: () => next })),
  });
  const invitationSet = (next: InvitationScreen, commands: Commands = []): Return => ({
    commands,
    model: withSettings(
      model,
      hosted,
      UiStruct.evolve(hosted.settings, { invitation: () => next }),
    ),
  });
  const withMembersAction = (action: MembersAction) =>
    UiStruct.evolve(members, { action: () => action });
  const maybeFilling = Option.liftPredicate(agents.form, AgentForm.guards.Filling);
  /** The "New agent" form changed by `change`, while it is open and nothing is being saved. */
  const formEdited = (
    change: (
      form: Extract<AgentForm, { readonly _tag: "Filling" }>,
    ) => Extract<AgentForm, { readonly _tag: "Filling" }>,
  ): Return =>
    Option.match(maybeFilling, {
      onNone: () => ignored,
      onSome: (form) =>
        form.isSaving ? ignored : agentsSet(UiStruct.evolve(agents, { form: () => change(form) })),
    });
  const maybeMembers = membersScreenOf(hosted);
  const maybeAgents = agentsScreenOf(hosted);
  const maybeInvitation = invitationScreenOf(hosted);
  const isWorking = MembersAction.guards.Working(members.action);
  /** The roster, the workspace and the person, when they may change members and the page holds the list. */
  const maybeManaging = Option.flatMap(maybeMembers, (screen) =>
    managesMembers(screen.workspace) && MembersLoad.guards.Listed(members.load)
      ? Option.some({ roster: members.load.roster, screen })
      : Option.none(),
  );
  /** A member's row the person may change, with the person's own standing. */
  const maybeRow = (userId: string) =>
    Option.flatMap(maybeManaging, ({ roster, screen }) =>
      Option.flatMap(
        Array.findFirst(roster.members, (member) => member.userId === userId),
        (member) => {
          const viewer = { role: screen.workspace.role, userId: screen.me.user.id };
          return mayChangeMember(viewer, member)
            ? Option.some({ member, roster, screen, viewer })
            : Option.none();
        },
      ),
    );
  return SettingsMessage.match(message, {
    ChangedAgentName: ({ name }) =>
      formEdited((form) =>
        UiStruct.evolve(form, { maybeError: () => Option.none(), name: () => name }),
      ),
    ChangedInviteEmail: ({ email }) =>
      Option.isSome(maybeManaging)
        ? membersSet(UiStruct.evolve(members, { email: () => email }))
        : ignored,
    ChangedInviteRole: ({ role }) =>
      Option.isSome(maybeManaging)
        ? membersSet(UiStruct.evolve(members, { role: () => role }))
        : ignored,
    ChangedMemberRole: ({ role, userId }) =>
      Option.match(maybeRow(userId), {
        onNone: () => ignored,
        onSome: ({ member, screen, viewer }) =>
          !isWorking && role !== member.role && Array.contains(rolesGivenBy(viewer.role), role)
            ? membersSet(
                withMembersAction(MembersAction.Working({ label: "Changing the role..." })),
                [ChangeMemberRole.make({ role, userId, workspace: screen.workspace.id })],
              )
            : ignored,
      }),
    ClickedAcceptInvitation: () =>
      Option.match(maybeInvitation, {
        onNone: () => ignored,
        onSome: ({ token }) =>
          InvitationScreen.guards.Offered(invitation) &&
          invitation.token === token &&
          !invitation.isAccepting
            ? invitationSet(
                InvitationScreen.Offered({
                  isAccepting: true,
                  maybeRefusal: Option.none(),
                  offer: invitation.offer,
                  token,
                }),
                [AcceptInvitation.make({ token })],
              )
            : ignored,
      }),
    ClickedCancelNewAgent: () =>
      AgentForm.guards.Filling(agents.form) && !agents.form.isSaving
        ? agentsSet(UiStruct.evolve(agents, { form: () => AgentForm.Closed() }))
        : ignored,
    ClickedCancelRemove: () =>
      MembersAction.guards.Confirming(members.action)
        ? membersSet(withMembersAction(MembersAction.Idle()))
        : ignored,
    ClickedConfirmRemove: () =>
      MembersAction.guards.Confirming(members.action)
        ? Option.match(maybeRow(members.action.userId), {
            onNone: () => ignored,
            onSome: ({ screen, member }) =>
              membersSet(
                withMembersAction(MembersAction.Working({ label: `Removing ${member.name}...` })),
                [RemoveMember.make({ userId: member.userId, workspace: screen.workspace.id })],
              ),
          })
        : ignored,
    ClickedDismissAgentsNotice: () =>
      AgentsNotice.guards.Refused(agents.notice)
        ? agentsSet(UiStruct.evolve(agents, { notice: () => AgentsNotice.Idle() }))
        : ignored,
    ClickedDismissMembersNotice: () =>
      MembersAction.guards.Limited(members.action) || MembersAction.guards.Refused(members.action)
        ? membersSet(withMembersAction(MembersAction.Idle()))
        : ignored,
    ClickedDoneWithToken: () =>
      AgentForm.guards.Created(agents.form)
        ? agentsSet(UiStruct.evolve(agents, { form: () => AgentForm.Closed() }))
        : ignored,
    ClickedNewAgent: () =>
      Option.isSome(maybeAgents) &&
      AgentsLoad.guards.Listed(agents.load) &&
      AgentForm.guards.Closed(agents.form)
        ? agentsSet(
            UiStruct.evolve(agents, {
              form: () =>
                AgentForm.Filling({
                  actions: ["read"],
                  documents: [],
                  isSaving: false,
                  maybeError: Option.none(),
                  name: "",
                }),
            }),
          )
        : ignored,
    ClickedRemoveMember: ({ userId }) =>
      Option.isSome(maybeRow(userId)) && !isWorking
        ? membersSet(withMembersAction(MembersAction.Confirming({ userId })))
        : ignored,
    ClickedRevokeAgent: ({ id }) =>
      Option.match(maybeAgents, {
        onNone: () => ignored,
        onSome: (screen) =>
          AgentsLoad.guards.Listed(agents.load) &&
          !AgentsNotice.guards.Working(agents.notice) &&
          Array.some(
            agents.load.fleet.agents,
            (agent) =>
              agent.id === id &&
              mayRevokeAgent({ role: screen.workspace.role, userId: screen.me.user.id }, agent),
          )
            ? agentsSet(
                UiStruct.evolve(agents, {
                  notice: () => AgentsNotice.Working({ label: "Revoking the agent..." }),
                }),
                [RevokeAgent.make({ id, workspace: screen.workspace.id })],
              )
            : ignored,
      }),
    ClickedRevokeInvitation: ({ id }) =>
      Option.match(maybeManaging, {
        onNone: () => ignored,
        onSome: ({ roster, screen }) =>
          !isWorking && Array.some(roster.invitations, (each) => each.id === id)
            ? membersSet(
                withMembersAction(MembersAction.Working({ label: "Revoking the invitation..." })),
                [RevokeInvitation.make({ id, workspace: screen.workspace.id })],
              )
            : ignored,
      }),
    SettledAcceptInvitation: ({ result, token }) =>
      InvitationScreen.guards.Offered(invitation) &&
      invitation.token === token &&
      invitation.isAccepting &&
      Option.exists(maybeInvitation, (screen) => screen.token === token)
        ? Result.match(result, {
            // The workspace is new to `/api/me`, which the page asked for once: the page is loaded again at the place the invitation leads to.
            onSuccess: () => ({
              commands: [LoadUrl.make({ href: destinationOf(invitation.offer) })],
              model: withSettings(
                model,
                hosted,
                UiStruct.evolve(hosted.settings, {
                  invitation: () => InvitationScreen.Accepted({ offer: invitation.offer, token }),
                }),
              ),
            }),
            onFailure: (refused) =>
              invitationSet(
                InvitationScreen.Offered({
                  isAccepting: false,
                  maybeRefusal: Option.some(refused.message),
                  offer: invitation.offer,
                  token,
                }),
              ),
          })
        : ignored,
    SettledChangeMemberRole: ({ result, workspace }) =>
      isWorking && Option.exists(maybeMembers, (screen) => screen.workspace.id === workspace)
        ? Result.match(result, {
            onFailure: (refused) =>
              membersSet(withMembersAction(MembersAction.Refused({ message: refused.message }))),
            onSuccess: (changed) =>
              membersSet(
                UiStruct.evolve(
                  rosterChanged(members, (roster) =>
                    UiStruct.evolve(roster, {
                      members: Array.map((member) =>
                        member.userId === changed.userId ? changed : member,
                      ),
                    }),
                  ),
                  { action: () => MembersAction.Idle() },
                ),
                refreshMembers(workspace, true),
              ),
          })
        : ignored,
    SettledCreateAgent: ({ result, submission, workspace }) =>
      Option.match(maybeFilling, {
        onNone: () => ignored,
        onSome: (form) =>
          form.isSaving &&
          submission === agents.submission &&
          Option.exists(maybeAgents, (screen) => screen.workspace.id === workspace)
            ? Result.match(result, {
                onFailure: (refused) =>
                  agentsSet(
                    UiStruct.evolve(agents, {
                      form: () =>
                        UiStruct.evolve(form, {
                          isSaving: () => false,
                          maybeError: () => Option.some(refused.message),
                        }),
                    }),
                  ),
                // The token is shown once, from here, and is in no other place of the Model.
                onSuccess: ({ agent, token }) =>
                  agentsSet(
                    UiStruct.evolve(
                      fleetChanged(agents, (fleet) =>
                        UiStruct.evolve(fleet, { agents: Array.append(agent) }),
                      ),
                      { form: () => AgentForm.Created({ agent, token }) },
                    ),
                    [LoadAgents.make({ workspace })],
                  ),
              })
            : ignored,
      }),
    SettledInviteMember: ({ result, workspace }) =>
      isWorking && Option.exists(maybeMembers, (screen) => screen.workspace.id === workspace)
        ? Result.match(result, {
            onFailure: (refused) =>
              membersSet(withMembersAction(MembersAction.Refused({ message: refused.message }))),
            onSuccess: (invited) =>
              membersSet(
                UiStruct.evolve(
                  rosterChanged(members, (roster) =>
                    UiStruct.evolve(roster, { invitations: Array.append(invited) }),
                  ),
                  { action: () => MembersAction.Idle(), email: () => "" },
                ),
                refreshMembers(workspace, true),
              ),
          })
        : ignored,
    SettledLoadAgents: ({ result, workspace }) =>
      Option.exists(maybeAgents, (screen) => screen.workspace.id === workspace) &&
      isAgentsOf(agents.load, workspace)
        ? Result.match(result, {
            // A refresh that fails leaves the list the page already holds.
            onFailure: (refused) =>
              AgentsLoad.guards.Loading(agents.load)
                ? agentsSet(
                    UiStruct.evolve(agents, { load: () => failedAgents(workspace, refused) }),
                  )
                : ignored,
            onSuccess: (fleet) =>
              agentsSet(
                UiStruct.evolve(agents, {
                  load: () => AgentsLoad.Listed({ fleet, workspace }),
                }),
              ),
          })
        : ignored,
    SettledLoadInvitation: ({ result, token }) =>
      InvitationScreen.guards.Loading(invitation) && invitation.token === token
        ? invitationSet(
            Result.match(result, {
              onFailure: (refused) => InvitationScreen.Failed({ message: refused.message, token }),
              onSuccess: (offer) =>
                InvitationScreen.Offered({
                  isAccepting: false,
                  maybeRefusal: Option.none(),
                  offer,
                  token,
                }),
            }),
          )
        : ignored,
    SettledLoadMembers: ({ result, workspace }) =>
      Option.exists(maybeMembers, (screen) => screen.workspace.id === workspace) &&
      isMembersOf(members.load, workspace)
        ? Result.match(result, {
            // A refresh that fails leaves the list the page already holds.
            onFailure: (refused) =>
              MembersLoad.guards.Loading(members.load)
                ? membersSet(
                    UiStruct.evolve(members, { load: () => failedMembers(workspace, refused) }),
                  )
                : ignored,
            onSuccess: (roster) =>
              membersSet(
                UiStruct.evolve(members, { load: () => MembersLoad.Listed({ roster, workspace }) }),
              ),
          })
        : ignored,
    SettledRemoveMember: ({ result, userId, workspace }) =>
      isWorking && Option.exists(maybeMembers, (screen) => screen.workspace.id === workspace)
        ? Result.match(result, {
            onFailure: (refused) =>
              membersSet(withMembersAction(MembersAction.Refused({ message: refused.message }))),
            onSuccess: () =>
              membersSet(
                UiStruct.evolve(
                  rosterChanged(members, (roster) =>
                    UiStruct.evolve(roster, {
                      members: Array.filter((member) => member.userId !== userId),
                    }),
                  ),
                  { action: () => MembersAction.Idle() },
                ),
                refreshMembers(workspace, true),
              ),
          })
        : ignored,
    SettledRevokeAgent: ({ result, workspace }) =>
      AgentsNotice.guards.Working(agents.notice) &&
      Option.exists(maybeAgents, (screen) => screen.workspace.id === workspace)
        ? Result.match(result, {
            onFailure: (refused) =>
              agentsSet(
                UiStruct.evolve(agents, {
                  notice: () => AgentsNotice.Refused({ message: refused.message }),
                }),
              ),
            // The list is asked for again, so what the server holds, with the agent revoked, wins.
            onSuccess: () =>
              agentsSet(UiStruct.evolve(agents, { notice: () => AgentsNotice.Idle() }), [
                LoadAgents.make({ workspace }),
              ]),
          })
        : ignored,
    SettledRevokeInvitation: ({ id, result, workspace }) =>
      isWorking && Option.exists(maybeMembers, (screen) => screen.workspace.id === workspace)
        ? Result.match(result, {
            onFailure: (refused) =>
              membersSet(withMembersAction(MembersAction.Refused({ message: refused.message }))),
            onSuccess: () =>
              membersSet(
                UiStruct.evolve(
                  rosterChanged(members, (roster) =>
                    UiStruct.evolve(roster, {
                      invitations: Array.filter((each) => each.id !== id),
                    }),
                  ),
                  { action: () => MembersAction.Idle() },
                ),
                refreshMembers(workspace, true),
              ),
          })
        : ignored,
    SubmittedInvite: () =>
      Option.match(maybeManaging, {
        onNone: () => ignored,
        onSome: ({ roster, screen }) => {
          const email = String.trim(members.email);
          return !isWorking && String.isNonEmpty(email)
            ? Option.match(memberLimitOf(roster), {
                onNone: () =>
                  membersSet(
                    withMembersAction(MembersAction.Working({ label: `Inviting ${email}...` })),
                    [
                      InviteMember.make({
                        email,
                        role: members.role,
                        workspace: screen.workspace.id,
                      }),
                    ],
                  ),
                onSome: (limited) => membersSet(withMembersAction(limited)),
              })
            : ignored;
        },
      }),
    SubmittedNewAgent: () =>
      Option.match(Option.all({ form: maybeFilling, screen: maybeAgents }), {
        onNone: () => ignored,
        onSome: ({ form, screen }) => {
          const name = String.trim(form.name);
          return !form.isSaving &&
            String.isNonEmpty(name) &&
            Array.isReadonlyArrayNonEmpty(form.documents) &&
            Array.isReadonlyArrayNonEmpty(form.actions)
            ? agentsSet(
                UiStruct.evolve(agents, {
                  form: () =>
                    UiStruct.evolve(form, {
                      isSaving: () => true,
                      maybeError: () => Option.none(),
                    }),
                  submission: Number.increment,
                }),
                [
                  CreateAgent.make({
                    actions: form.actions,
                    documents: form.documents,
                    name,
                    submission: Number.increment(agents.submission),
                    workspace: screen.workspace.id,
                  }),
                ],
              )
            : ignored;
        },
      }),
    ToggledAgentAction: ({ action }) =>
      formEdited((form) =>
        UiStruct.evolve(form, {
          actions: (actions) =>
            Array.filter(AGENT_ACTIONS, (each) => Array.contains(toggled(actions, action), each)),
          maybeError: () => Option.none(),
        }),
      ),
    ToggledAgentDocument: ({ id }) =>
      Option.exists(Option.liftPredicate(agents.load, AgentsLoad.guards.Listed), ({ fleet }) =>
        Array.some(fleet.documents, (document) => document.id === id),
      )
        ? formEdited((form) =>
            UiStruct.evolve(form, {
              documents: (documents) => toggled(documents, id),
              maybeError: () => Option.none(),
            }),
          )
        : ignored,
  });
};
