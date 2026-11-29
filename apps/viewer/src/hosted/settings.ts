import {
  Agent,
  AgentScope,
  Document,
  Entitlements,
  Invitation,
  Member,
  Role,
} from "@prddd/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Predicate, Schema } from "effect";

// THE WORKSPACE SETTINGS SCREENS (spec.hosted-launch.workspace-settings)
//
// What the Members page, the Agents page and the invitation page hold, and every fact about them,
// in one place: `HostedModel.settings` is one field and `HostedMessage.Settings` one case, so the
// screens that come after these add their own beside them without editing these.

// WHAT THE ROUTES ANSWER

/** The reply of a refused request: the status, which tells a `404` from the rest, and the reason in the API's own words. */
export const Rejection = Schema.Struct({ message: Schema.String, status: Schema.Int });
export type Rejection = typeof Rejection.Type;

/**
 * What `GET /api/workspaces/:id/members` returns: the members with their roles, and for admins and
 * owners the invitations still to answer. A member of no standing to see them gets no `invitations`.
 */
export const MembersReply = Schema.Struct({
  invitations: Schema.optionalKey(Schema.Array(Invitation)),
  members: Schema.Array(Member),
});

/** What `POST /api/workspaces/:id/agents` returns: the agent, and its token, which is never sent again. */
export const CreatedAgent = Schema.Struct({ agent: Agent, token: Schema.String });

/**
 * What `GET /api/invitations/:token` returns, which the invitation page shows before "Accept": where
 * it leads and with what. The spec gives the accept route and no way to read an invitation first,
 * so this is the one route of these screens that is the viewer's own proposal.
 */
export const InvitationOffer = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    role: Schema.Literals(["admin", "member"]),
    workspaceId: Schema.String,
    workspaceName: Schema.String,
  }),
  Schema.Struct({
    access: Schema.Literals(["read", "comment"]),
    documentId: Schema.String,
    documentTitle: Schema.String,
    kind: Schema.Literal("document"),
    workspaceId: Schema.String,
    workspaceName: Schema.String,
  }),
]);
export type InvitationOffer = typeof InvitationOffer.Type;

// THE MEMBERS PAGE

/** The roles an invitation can carry: a person is made an owner by another owner, not by an email. */
export const InviteRole = Schema.Literals(["member", "admin"]);
export type InviteRole = typeof InviteRole.Type;

/** What `POST /api/workspaces/:id/invitations` takes. */
export const InviteBody = Schema.Struct({ email: Schema.NonEmptyString, role: InviteRole });

/** What `PATCH /api/workspaces/:id/members/:user` takes. */
export const RoleBody = Schema.Struct({ role: Role });

/** What `POST /api/workspaces/:id/agents` takes. */
export const NewAgentBody = Schema.Struct({ name: Schema.NonEmptyString, scope: AgentScope });

/** The agents `GET /api/workspaces/:id/agents` lists. */
export const AgentsReply = Schema.Array(Agent);

/** The member `PATCH /api/workspaces/:id/members/:user` returns. */
export const MemberReply = Member;

/** The invitation `POST /api/workspaces/:id/invitations` returns. */
export const InvitationReply = Invitation;

/** A member as the API sends it, decoded. */
const MemberType = Schema.toType(Member);
type MemberOf = typeof MemberType.Type;
/** One of the roles a member can have. */
export type RoleName = Role;

/** What the Members page lists once it has arrived, with the plan it is on when the person manages. */
export const Roster = Schema.Struct({
  entitlements: Schema.Option(Schema.toType(Entitlements)),
  invitations: Schema.Array(Schema.toType(Invitation)),
  members: Schema.Array(MemberType),
});
export type Roster = typeof Roster.Type;

/** The Members page as it loads. `Unavailable` is a `404`: a guest never reaches the page. */
export const MembersLoad = UiSchema.TaggedEnum({
  Failed: { error: Schema.String, workspace: Schema.String },
  Idle: {},
  Listed: { roster: Roster, workspace: Schema.String },
  Loading: { workspace: Schema.String },
  Unavailable: { workspace: Schema.String },
});
export type MembersLoad = typeof MembersLoad.Type;

/** What the Members page is doing besides listing: nothing, explaining a limit, asking, working, or showing a refusal. */
export const MembersAction = UiSchema.TaggedEnum({
  /** "Remove" asked first: nothing is sent until it is confirmed. */
  Confirming: { userId: Schema.String },
  Idle: {},
  /** The note "Invite by email" opened instead of sending a request that would not fit. */
  Limited: { allowed: Schema.Int, plan: Schema.String, used: Schema.Int },
  /** A request the server refused, in its own words. */
  Refused: { message: Schema.String },
  /** A request is out. Another cannot start. */
  Working: { label: Schema.String },
});
export type MembersAction = typeof MembersAction.Type;

export const MembersModel = Schema.Struct({
  action: MembersAction,
  /** What the invitation form's address field holds. */
  email: Schema.String,
  load: MembersLoad,
  /** The role the invitation form will send. */
  role: InviteRole,
});
export type MembersModel = typeof MembersModel.Type;

/** Whether a workspace's members are the person's to change: an owner or admin of a team workspace. */
export const managesMembers = (workspace: {
  readonly kind: "personal" | "team";
  readonly role: RoleName;
}): boolean => workspace.kind === "team" && workspace.role !== "member";

/** The roles the person at the page may give: an owner may name owners, an admin may not. */
export const rolesGivenBy = (viewer: RoleName): ReadonlyArray<RoleName> =>
  viewer === "owner" ? ["owner", "admin", "member"] : ["admin", "member"];

/**
 * Whether the person at the page may change or remove `member`'s row. Their own row is left alone,
 * which also keeps the last owner, who is always the person's own row when no other owner is
 * there, from being demoted or removed; an owner's row needs an owner.
 */
export const mayChangeMember = (
  viewer: { readonly role: RoleName; readonly userId: string },
  member: MemberOf,
): boolean =>
  viewer.role !== "member" &&
  member.userId !== viewer.userId &&
  (member.role !== "owner" || viewer.role === "owner");

// THE AGENTS PAGE

/** What an agent may do on the PRDs of its scope. */
export const AgentAction = Schema.Literals(["read", "progress", "comment"]);
export type AgentAction = typeof AgentAction.Type;

/** Every action an agent can be given, in the order the form lists them. */
export const AGENT_ACTIONS: ReadonlyArray<AgentAction> = ["read", "progress", "comment"];

/** What the Agents page lists once it has arrived: the agents, the PRDs a new one may act on, and the people they act for. */
export const Fleet = Schema.Struct({
  agents: Schema.Array(Schema.toType(Agent)),
  documents: Schema.Array(Schema.toType(Document)),
  /** Why the PRDs did not load: the agents are listed, and revoked, all the same, but the form has none to offer. */
  documentsError: Schema.Option(Schema.String),
  members: Schema.Array(MemberType),
});
export type Fleet = typeof Fleet.Type;

/**
 * Whether the person at the page may revoke `agent`: it is not revoked already, and either it acts
 * for them or they are an admin or owner of the workspace.
 */
export const mayRevokeAgent = (
  viewer: { readonly role: RoleName; readonly userId: string },
  agent: { readonly for: string; readonly revokedAt: unknown },
): boolean =>
  Predicate.isNull(agent.revokedAt) && (agent.for === viewer.userId || viewer.role !== "member");

export const AgentsLoad = UiSchema.TaggedEnum({
  Failed: { error: Schema.String, workspace: Schema.String },
  Idle: {},
  Listed: { fleet: Fleet, workspace: Schema.String },
  Loading: { workspace: Schema.String },
  Unavailable: { workspace: Schema.String },
});
export type AgentsLoad = typeof AgentsLoad.Type;

/**
 * The "New agent" form: shut, asking for what the agent may do, or showing the token the server made.
 * The token is in the Model only as `Created`, which every other screen and the page's own "Done" end.
 */
export const AgentForm = UiSchema.TaggedEnum({
  Closed: {},
  Created: { agent: Schema.toType(Agent), token: Schema.String },
  Filling: {
    actions: Schema.Array(AgentAction),
    documents: Schema.Array(Schema.String),
    isSaving: Schema.Boolean,
    maybeError: Schema.Option(Schema.String),
    name: Schema.String,
  },
});
export type AgentForm = typeof AgentForm.Type;

/** What the Agents page says besides the list: nothing, that a revocation is under way, or why one was refused. */
export const AgentsNotice = UiSchema.TaggedEnum({
  Idle: {},
  Refused: { message: Schema.String },
  Working: { label: Schema.String },
});
export type AgentsNotice = typeof AgentsNotice.Type;

export const AgentsModel = Schema.Struct({
  form: AgentForm,
  load: AgentsLoad,
  notice: AgentsNotice,
  /**
   * How many times "Create agent" has been sent, for the page's life. A reply carries the number of
   * its request, so one that arrives after the person left and sent another cannot take the place
   * of the form that is waiting.
   */
  submission: Schema.Int,
});
export type AgentsModel = typeof AgentsModel.Type;

// THE INVITATION PAGE

/** The invitation page as it loads, and where it leaves the person once they accept. */
export const InvitationScreen = UiSchema.TaggedEnum({
  Accepted: { offer: InvitationOffer, token: Schema.String },
  /** The invitation could not be read, or was refused: the reason is the API's. */
  Failed: { message: Schema.String, token: Schema.String },
  Idle: {},
  Loading: { token: Schema.String },
  Offered: {
    isAccepting: Schema.Boolean,
    maybeRefusal: Schema.Option(Schema.String),
    offer: InvitationOffer,
    token: Schema.String,
  },
});
export type InvitationScreen = typeof InvitationScreen.Type;

// THE MODEL

/** What the hosted build holds for the settings screens and the invitation page. */
export const SettingsModel = Schema.Struct({
  agents: AgentsModel,
  invitation: InvitationScreen,
  members: MembersModel,
});
export type SettingsModel = typeof SettingsModel.Type;

/** A hosted build that has opened no settings screen. */
export const NO_SETTINGS: SettingsModel = {
  agents: {
    form: AgentForm.Closed(),
    load: AgentsLoad.Idle(),
    notice: AgentsNotice.Idle(),
    submission: 0,
  },
  invitation: InvitationScreen.Idle(),
  members: { action: MembersAction.Idle(), email: "", load: MembersLoad.Idle(), role: "member" },
};

// THE MESSAGES

/** What happens on the settings screens and the invitation page, named as facts. */
export const SettingsMessage = UiSchema.TaggedEnum({
  /** The invitation form's address changed. */
  ChangedInviteEmail: { email: Schema.String },
  /** The invitation form's role changed. */
  ChangedInviteRole: { role: InviteRole },
  /** A member's role menu chose a role. */
  ChangedMemberRole: { role: Role, userId: Schema.String },
  /** "Cancel" beside the question "Remove" asked. */
  ClickedCancelRemove: {},
  /** "Cancel" on the "New agent" form. */
  ClickedCancelNewAgent: {},
  /** "Accept" on the invitation page. */
  ClickedAcceptInvitation: {},
  /** The confirmation of the question "Remove" asked. */
  ClickedConfirmRemove: {},
  /** "Dismiss" on a note or a refusal of the Agents page. */
  ClickedDismissAgentsNotice: {},
  /** "Dismiss" on a note or a refusal of the Members page. */
  ClickedDismissMembersNotice: {},
  /** "Done" under a new agent's token. */
  ClickedDoneWithToken: {},
  /** "New agent". */
  ClickedNewAgent: {},
  /** "Remove" on a member's row. */
  ClickedRemoveMember: { userId: Schema.String },
  /** "Revoke" on an agent's row. */
  ClickedRevokeAgent: { id: Schema.String },
  /** "Revoke" on a pending invitation. */
  ClickedRevokeInvitation: { id: Schema.String },
  /** The new agent's name changed. */
  ChangedAgentName: { name: Schema.String },
  /** `GET /api/workspaces/:id/agents` and what the form offers: the agents, or why they did not load. */
  SettledLoadAgents: {
    result: Schema.Result(Fleet, Rejection),
    workspace: Schema.String,
  },
  /** `GET /api/workspaces/:id/members` and the entitlements: the roster, or why it did not load. */
  SettledLoadMembers: {
    result: Schema.Result(Roster, Rejection),
    workspace: Schema.String,
  },
  /** `GET /api/invitations/:token`: what the invitation grants, or why it was refused. */
  SettledLoadInvitation: {
    result: Schema.Result(InvitationOffer, Rejection),
    token: Schema.String,
  },
  /** `POST /api/invitations/:token/accept`: accepted, or the API's own words. */
  SettledAcceptInvitation: {
    result: Schema.Result(Schema.Void, Rejection),
    token: Schema.String,
  },
  /** `PATCH /api/workspaces/:id/members/:user`: the member with the new role, or why not. */
  SettledChangeMemberRole: {
    result: Schema.Result(MemberType, Rejection),
    workspace: Schema.String,
  },
  /** `POST /api/workspaces/:id/agents`: the agent and its token, or why not. */
  SettledCreateAgent: {
    result: Schema.Result(Schema.toType(CreatedAgent), Rejection),
    submission: Schema.Int,
    workspace: Schema.String,
  },
  /** `POST /api/workspaces/:id/invitations`: the pending invitation, or why not. */
  SettledInviteMember: {
    result: Schema.Result(Schema.toType(Invitation), Rejection),
    workspace: Schema.String,
  },
  /** `DELETE /api/workspaces/:id/members/:user`: removed, or why not. */
  SettledRemoveMember: {
    result: Schema.Result(Schema.Void, Rejection),
    userId: Schema.String,
    workspace: Schema.String,
  },
  /** `DELETE /api/workspaces/:id/agents/:agent`: revoked, or why not. */
  SettledRevokeAgent: {
    result: Schema.Result(Schema.Void, Rejection),
    workspace: Schema.String,
  },
  /** `DELETE /api/workspaces/:id/invitations/:inv`: revoked, or why not. */
  SettledRevokeInvitation: {
    id: Schema.String,
    result: Schema.Result(Schema.Void, Rejection),
    workspace: Schema.String,
  },
  /** "Invite by email", or Enter in the address field. */
  SubmittedInvite: {},
  /** "Create agent", or Enter in the name field. */
  SubmittedNewAgent: {},
  /** An action's checkbox on the "New agent" form. */
  ToggledAgentAction: { action: AgentAction },
  /** A PRD's checkbox on the "New agent" form. */
  ToggledAgentDocument: { id: Schema.String },
});
export type SettingsMessage = typeof SettingsMessage.Type;
