import type { Me, MyWorkspace } from "@prddd/contract/hosted";
import { Role } from "@prddd/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Array, Option, Schema } from "effect";

import type { Message } from "../../message.ts";
import {
  MembersAction,
  MembersLoad,
  SettingsMessage,
  InviteRole,
  managesMembers,
  mayChangeMember,
  rolesGivenBy,
  type MembersModel,
  type Roster,
  type RoleName,
} from "../settings.ts";
import { memberLimitText, settingsMessage } from "../settingsUpdate.ts";
import { settingsNavView, unavailableView } from "./settingsNavView.ts";
import { billingPathOf } from "./documentListView.ts";

const INVITE_FIELD_ID = "invite-email";
const INVITE_ROLE_ID = "invite-role";

/** What a confirmation of "Remove" says: what the person loses, and how soon. */
export const REMOVE_QUESTION =
  "They lose access to this workspace's PRDs at once, including in tabs they have open.";

const decodeRole = Schema.decodeUnknownOption(Role);
const decodeInviteRole = Schema.decodeUnknownOption(InviteRole);

const dismissView = (h: Html.H<Message>) =>
  h.button
    .class("btn")
    .attr("type", "button")
    .on("click", settingsMessage(SettingsMessage.ClickedDismissMembersNotice()))
    .children("Dismiss");

/**
 * What the page says besides the lists: the limit "Invite by email" found, before any request
 * was sent, with "Upgrade" for an owner of a workspace that bills; the reason a request was
 * refused; or that one is under way.
 */
const noticeView = (
  h: Html.H<Message>,
  workspace: MyWorkspace,
  action: MembersAction,
  roster: Roster,
) =>
  MembersAction.match(action, {
    Confirming: () => null,
    Idle: () => null,
    Limited: (limited) =>
      h.div
        .class("panel")
        .attr("role", "status")
        .attr("data-limit-note", "members")
        .children(
          h.p.attr("data-limit-text", "").children(memberLimitText(limited)),
          workspace.role === "owner" &&
            Option.exists(roster.entitlements, ({ billing }) => billing === "managed")
            ? h.a.class("btn").attr("href", billingPathOf(workspace.id)).children("Upgrade")
            : null,
          dismissView(h),
        ),
    Refused: ({ message }) =>
      h.div
        .attr("data-refused", "")
        .children(h.p.attr("role", "alert").children(message), dismissView(h)),
    Working: ({ label }) => h.p.attr("role", "status").attr("data-working", "").children(label),
  });

/** "Invite by email": the address and the role it carries, with its button. */
const inviteFormView = (h: Html.H<Message>, members: MembersModel) =>
  h.form
    .class("field")
    .attr("data-invite", "")
    .on("submit", settingsMessage(SettingsMessage.SubmittedInvite()))
    .children(
      h.label.attr("for", INVITE_FIELD_ID).children("Email to invite"),
      h.input
        .id(INVITE_FIELD_ID)
        .attr("type", "email")
        .attr("autocomplete", "off")
        .value(members.email)
        .disabled(MembersAction.guards.Working(members.action))
        .on("input", ({ value }) =>
          settingsMessage(SettingsMessage.ChangedInviteEmail({ email: value })),
        ),
      h.label.attr("for", INVITE_ROLE_ID).children("Role of the invitation"),
      h.select
        .id(INVITE_ROLE_ID)
        .value(members.role)
        .disabled(MembersAction.guards.Working(members.action))
        .on("change", ({ value }) =>
          Option.getOrUndefined(
            Option.map(decodeInviteRole(value), (role) =>
              settingsMessage(SettingsMessage.ChangedInviteRole({ role })),
            ),
          ),
        )
        .children(
          Array.map(InviteRole.literals, (role) =>
            h.option.key(role).attr("value", role).children(role),
          ),
        ),
      h.button
        .class("btn")
        .attr("type", "submit")
        .disabled(MembersAction.guards.Working(members.action))
        .children("Invite by email"),
    );

/** A member's role: a menu for the roles the person may give, else the role as text. */
const roleView = (
  h: Html.H<Message>,
  viewerRole: RoleName,
  member: Roster["members"][number],
  isChangeable: boolean,
  isWorking: boolean,
) =>
  isChangeable
    ? h.select
        .attr("aria-label", `Role of ${member.name}`)
        .value(member.role)
        .disabled(isWorking)
        .on("change", ({ value }) =>
          Option.getOrUndefined(
            Option.map(decodeRole(value), (role) =>
              settingsMessage(SettingsMessage.ChangedMemberRole({ role, userId: member.userId })),
            ),
          ),
        )
        .children(
          Array.map(rolesGivenBy(viewerRole), (role) =>
            h.option.key(role).attr("value", role).children(role),
          ),
        )
    : h.span.attr("data-role", member.role).children(member.role);

const memberRowView = (
  h: Html.H<Message>,
  viewer: { readonly role: RoleName; readonly userId: string },
  members: MembersModel,
  roster: Roster,
  member: Roster["members"][number],
) => {
  const isChangeable = mayChangeMember(viewer, member);
  const isWorking = MembersAction.guards.Working(members.action);
  const isConfirming =
    MembersAction.guards.Confirming(members.action) && members.action.userId === member.userId;
  return h.li
    .key(member.userId)
    .class("row")
    .attr("data-member", member.userId)
    .children(
      h.span.class("row-title").children(member.name),
      h.span.attr("data-email", "").children(member.email),
      roleView(h, viewer.role, member, isChangeable, isWorking),
      isConfirming
        ? h.div
            .attr("data-remove-question", "")
            .attr("role", "alert")
            .children(
              h.p.children(REMOVE_QUESTION),
              h.button
                .class("btn")
                .attr("type", "button")
                .on("click", settingsMessage(SettingsMessage.ClickedConfirmRemove()))
                .children("Remove member"),
              h.button
                .class("btn")
                .attr("type", "button")
                .on("click", settingsMessage(SettingsMessage.ClickedCancelRemove()))
                .children("Cancel"),
            )
        : isChangeable
          ? h.button
              .class("btn")
              .attr("type", "button")
              .attr("aria-label", `Remove ${member.name}`)
              .disabled(isWorking)
              .on(
                "click",
                settingsMessage(SettingsMessage.ClickedRemoveMember({ userId: member.userId })),
              )
              .children("Remove")
          : null,
    );
};

/** Each invitation that still waits for an answer, with "Revoke" for a manager. */
const invitationsView = (h: Html.H<Message>, members: MembersModel, roster: Roster) => {
  const pending = Array.filter(
    roster.invitations,
    (invitation) => invitation.kind === "workspace" && invitation.status === "pending",
  );
  return Array.match(pending, {
    onEmpty: () => null,
    onNonEmpty: (invitations) =>
      h.section
        .attr("data-invitations", "")
        .attr("aria-label", "Pending invitations")
        .children(
          h.h3.children("Pending invitations"),
          h.ul.children(
            Array.map(invitations, (invitation) =>
              h.li
                .key(invitation.id)
                .class("row")
                .attr("data-invitation", invitation.id)
                .children(
                  h.span.class("row-title").children(invitation.email),
                  h.span
                    .attr("data-status", invitation.status)
                    .children(
                      invitation.kind === "workspace"
                        ? `Pending, as ${invitation.role}`
                        : "Pending",
                    ),
                  h.button
                    .class("btn")
                    .attr("type", "button")
                    .attr("aria-label", `Revoke the invitation to ${invitation.email}`)
                    .disabled(MembersAction.guards.Working(members.action))
                    .on(
                      "click",
                      settingsMessage(
                        SettingsMessage.ClickedRevokeInvitation({ id: invitation.id }),
                      ),
                    )
                    .children("Revoke"),
                ),
            ),
          ),
        ),
  });
};

const listedView = (
  h: Html.H<Message>,
  me: Me,
  workspace: MyWorkspace,
  members: MembersModel,
  roster: Roster,
) => {
  const isManager = managesMembers(workspace);
  const viewer = { role: workspace.role, userId: me.user.id };
  return [
    workspace.kind === "personal"
      ? h.p
          .attr("data-personal", "")
          .children("A personal workspace has one member. Make a team workspace to invite people.")
      : null,
    isManager ? noticeView(h, workspace, members.action, roster) : null,
    isManager ? inviteFormView(h, members) : null,
    h.ul
      .attr("data-members", "")
      .children(
        Array.map(roster.members, (member) => memberRowView(h, viewer, members, roster, member)),
      ),
    isManager ? invitationsView(h, members, roster) : null,
  ];
};

/**
 * `/settings/w/<ws>/members`: each member with their role, and for an owner or admin of a team
 * workspace the invitation form, a role menu and "Remove" on each row, and the pending invitations
 * with "Revoke". A member sees the list read-only; a guest, whom the API gives a `404`, sees "Not
 * available".
 */
export const membersScreenView = (h: Html.H<Message>, me: Me, id: string, members: MembersModel) =>
  Option.match(
    Array.findFirst(me.workspaces, (workspace) => workspace.id === id),
    {
      onNone: () => unavailableView(h, "members"),
      onSome: (workspace) =>
        MembersLoad.guards.Unavailable(members.load)
          ? unavailableView(h, "members")
          : h.section
              .class("hosted-screen")
              .attr("data-screen", "members")
              .children(
                h.h2.children("Members"),
                settingsNavView(h, workspace, "members"),
                MembersLoad.match(members.load, {
                  Failed: ({ error }) =>
                    h.p.attr("role", "alert").children(`The members did not load: ${error}`),
                  Idle: () => null,
                  Listed: ({ roster }) => listedView(h, me, workspace, members, roster),
                  Loading: () =>
                    h.p
                      .attr("role", "status")
                      .attr("data-loading", "")
                      .children("Loading the members..."),
                  Unavailable: () => null,
                }),
              ),
    },
  );
