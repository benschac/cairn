import type { Access, MemberAccess } from "@prddd/contract/hosted";
import { Access as AccessSchema, MemberAccess as MemberAccessSchema } from "@prddd/contract/hosted";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, Option, Schema } from "effect";

import type { Message } from "../../message.ts";
import {
  Dialog,
  GuestAccess,
  SharingMessage,
  Step,
  isBusy,
  isFree,
  levelsFor,
  mayChangeLevel,
  type Open,
  type Reason,
  type Roster,
  type Sharing,
  type Subject,
} from "../sharing.ts";
import { canManage, sharingMessage } from "../sharingUpdate.ts";

const MEMBER_ACCESS_ID = "sharing-member-access";
const GUEST_EMAIL_ID = "sharing-guest-email";

/** What a PRD's visibility says to everyone who opens the dialog. */
export const PRIVATE_LINE = "Private. Only the people above can open it.";
export const PUBLIC_LINE = "Public. Anyone with the address, and search engines, can read it.";

/** The first step of making a PRD public: what becomes public, which is all that anyone then reads. */
export const PUBLIC_EXPOSES: ReadonlyArray<string> = [
  "The current text of the PRD.",
  "Its comments, resolved ones included, and their authors' names.",
  "The spec, the tasks and their statuses.",
];

/** And what stays private. */
export const PUBLIC_STAYS_PRIVATE =
  "These stay private: earlier revisions, code, agent transcripts and repository access, and the people who have access.";

/** The first step of making a PRD private: what changes at once, and what cannot be taken back. */
export const PRIVATE_EFFECTS: ReadonlyArray<string> = [
  "Signed-out visitors lose access at the next load.",
  "The PRD leaves prddd's discovery and search at once.",
  "Copies others have made, and search engines' caches, cannot be recalled at once.",
];

/** The level a menu names, and the person's level as text. */
const LEVELS: Record<Access | "none", string> = {
  comment: "Can comment",
  edit: "Can edit",
  manage: "Can manage",
  none: "No access",
  read: "Can read",
};

/** The verb a sentence uses for what a level lets a person do. */
const VERBS: Record<Access, string> = {
  comment: "comment on",
  edit: "edit",
  manage: "manage",
  read: "read",
};

/** Why a person has the level they have. */
const REASONS: Record<Reason, string> = {
  admin: "Admin",
  invited: "Invited",
  "member-access": "Member access",
  owner: "Owner",
};

const decodeAccess = Schema.decodeUnknownOption(AccessSchema);
const decodeMemberAccess = Schema.decodeUnknownOption(MemberAccessSchema);
const decodeGuestAccess = Schema.decodeUnknownOption(GuestAccess);

/** The place the PRD's workspace is called in a sentence. */
const placeOf = (subject: Subject): string =>
  Option.getOrElse(subject.workspaceName, () => "this workspace");

/** `Everyone in Acme can edit.`, which says what the members' access is. */
export const memberLineOf = (subject: Subject): string =>
  subject.memberAccess === "none"
    ? `Being in ${placeOf(subject)} gives no access to this PRD by itself.`
    : `Everyone in ${placeOf(subject)} can ${VERBS[subject.memberAccess]}.`;

const optionsView = <A extends string>(
  h: Html.H<Message>,
  levels: ReadonlyArray<A>,
  label: (level: A) => string,
) => Array.map(levels, (level) => h.option.key(level).attr("value", level).children(label(level)));

/** The sentence about the members, with a menu to change it for managers. */
const memberAccessView = (h: Html.H<Message>, subject: Subject, isEnabled: boolean) =>
  h.div.attr("data-member-access", "").children(
    h.p.attr("data-member-line", "").children(memberLineOf(subject)),
    canManage(subject)
      ? h.select
          .id(MEMBER_ACCESS_ID)
          .attr("aria-label", `What everyone in ${placeOf(subject)} can do`)
          .value(subject.memberAccess)
          .disabled(!isEnabled)
          .on("change", ({ value }) =>
            Option.getOrUndefined(
              Option.map(decodeMemberAccess(value), (memberAccess) =>
                sharingMessage(SharingMessage.ChangedMemberAccess({ memberAccess })),
              ),
            ),
          )
          .children(
            optionsView<MemberAccess>(h, MemberAccessSchema.literals, (level) => LEVELS[level]),
          )
      : null,
  );

/** One person: who they are, how they have access, and for a manager the level menu and "Remove". */
const personView = (
  h: Html.H<Message>,
  isEnabled: boolean,
  memberAccess: Subject["memberAccess"],
  person: Roster["people"][number],
) =>
  h.li
    .key(person.userId)
    .class("row")
    .attr("data-person", person.userId)
    .children(
      h.span.class("row-title").children(person.name),
      h.span.attr("data-email", "").children(person.email),
      h.span.attr("data-kind", "").children(person.kind),
      h.span.attr("data-reason", "").children(REASONS[person.reason]),
      mayChangeLevel(person)
        ? h.select
            .attr("aria-label", `Access of ${person.name}`)
            .value(person.access)
            .disabled(!isEnabled)
            .on("change", ({ value }) =>
              Option.getOrUndefined(
                Option.map(decodeAccess(value), (access) =>
                  sharingMessage(
                    SharingMessage.ChangedPersonAccess({ access, userId: person.userId }),
                  ),
                ),
              ),
            )
            .children(
              optionsView<Access | "none">(
                h,
                person.access === "none"
                  ? Array.prepend(levelsFor(person, memberAccess), "none")
                  : levelsFor(person, memberAccess),
                (level) => LEVELS[level],
              ),
            )
        : h.span.attr("data-level", "").children(LEVELS[person.access]),
      person.reason === "invited"
        ? h.button
            .class("btn")
            .attr("type", "button")
            .attr("aria-label", `Remove ${person.name}`)
            .disabled(!isEnabled)
            .on(
              "click",
              sharingMessage(SharingMessage.ClickedRemovePerson({ userId: person.userId })),
            )
            .children("Remove")
        : null,
    );

/** Each person with a grant, and the guest invitations that wait for an answer. */
const rosterView = (
  h: Html.H<Message>,
  isEnabled: boolean,
  memberAccess: Subject["memberAccess"],
  roster: Roster,
) => {
  const pending = Array.filter(
    roster.invitations,
    (invitation) => invitation.kind === "document" && invitation.status === "pending",
  );
  return [
    Array.match(roster.people, {
      onEmpty: () => null,
      onNonEmpty: (people) =>
        h.div
          .attr("data-people", "")
          .children(
            h.h4.children("People with access"),
            h.ul.children(
              Array.map(people, (person) => personView(h, isEnabled, memberAccess, person)),
            ),
          ),
    }),
    Array.match(pending, {
      onEmpty: () => null,
      onNonEmpty: (invitations) =>
        h.div.attr("data-invitations", "").children(
          h.h4.children("Pending invitations"),
          h.ul.children(
            Array.map(invitations, (invitation) =>
              h.li
                .key(invitation.id)
                .attr("data-invitation", invitation.id)
                .children(
                  invitation.kind === "document"
                    ? `${invitation.email}, ${LEVELS[invitation.access]}. Waiting for an answer.`
                    : invitation.email,
                ),
            ),
          ),
        ),
    }),
  ];
};

/** "Invite a guest": an address, and the level the guest gets, which is never more than a comment. */
const guestFormView = (h: Html.H<Message>, open: Open, isEnabled: boolean) =>
  h.form
    .class("field")
    .attr("data-guest-invite", "")
    .on("submit", sharingMessage(SharingMessage.SubmittedGuest()))
    .children(
      h.h4.children("Invite a guest"),
      h.label.attr("for", GUEST_EMAIL_ID).children("Guest email"),
      h.input
        .id(GUEST_EMAIL_ID)
        .attr("type", "email")
        .attr("autocomplete", "off")
        .value(open.guestEmail)
        .disabled(!isEnabled)
        .on("input", ({ value }) =>
          sharingMessage(SharingMessage.ChangedGuestEmail({ email: value })),
        ),
      h.select
        .attr("aria-label", "Guest access")
        .value(open.guestAccess)
        .disabled(!isEnabled)
        .on("change", ({ value }) =>
          Option.getOrUndefined(
            Option.map(decodeGuestAccess(value), (access) =>
              sharingMessage(SharingMessage.ChangedGuestAccess({ access })),
            ),
          ),
        )
        .children(optionsView(h, GuestAccess.literals, (level) => LEVELS[level])),
      h.button.class("btn").attr("type", "submit").disabled(!isEnabled).children("Invite a guest"),
    );

const buttonView = (h: Html.H<Message>, label: string, message: SharingMessage) =>
  h.button.class("btn").attr("type", "button").on("click", sharingMessage(message)).children(label);

/** The two-step change of visibility: the line that says where the PRD stands, and the step the person is in. */
const visibilityView = (h: Html.H<Message>, subject: Subject, step: Step, isEnabled: boolean) => {
  const isConfirming = Step.guards.ConfirmingPublic(step) || Step.guards.ConfirmingPrivate(step);
  return h.div
    .attr("data-visibility-section", "")
    .children(
      h.p
        .attr("data-visibility", subject.visibility)
        .children(subject.visibility === "public" ? PUBLIC_LINE : PRIVATE_LINE),
      canManage(subject) && !isConfirming
        ? subject.visibility === "public"
          ? h.button
              .class("btn")
              .attr("type", "button")
              .disabled(!isEnabled)
              .on("click", sharingMessage(SharingMessage.ClickedMakePrivate()))
              .children("Make private…")
          : h.button
              .class("btn")
              .attr("type", "button")
              .disabled(!isEnabled)
              .on("click", sharingMessage(SharingMessage.ClickedMakePublic()))
              .children("Make public…")
        : null,
    );
};

/** What the dialog says besides the lists: the second step of a change of visibility, a request under way, or a refusal. */
const stepView = (h: Html.H<Message>, step: Step) =>
  Step.match(step, {
    ConfirmingPrivate: () =>
      h.div
        .attr("role", "group")
        .attr("aria-label", "Make private")
        .attr("data-confirm", "private")
        .children(
          h.p.children("Making this PRD private means:"),
          h.ul.children(Array.map(PRIVATE_EFFECTS, (line) => h.li.key(line).children(line))),
          buttonView(h, "Make private", SharingMessage.ClickedConfirmPrivate()),
          buttonView(h, "Cancel", SharingMessage.ClickedCancelStep()),
        ),
    ConfirmingPublic: () =>
      h.div
        .attr("role", "group")
        .attr("aria-label", "Make public")
        .attr("data-confirm", "public")
        .children(
          h.p.children(
            "Making this PRD public lets anyone with the address, and search engines, read:",
          ),
          h.ul.children(Array.map(PUBLIC_EXPOSES, (line) => h.li.key(line).children(line))),
          h.p.attr("data-stays-private", "").children(PUBLIC_STAYS_PRIVATE),
          buttonView(h, "Make public", SharingMessage.ClickedConfirmPublic()),
          buttonView(h, "Cancel", SharingMessage.ClickedCancelStep()),
        ),
    Idle: () => null,
    Refused: ({ message }) =>
      h.div
        .attr("data-refused", "")
        .children(
          h.p.attr("role", "alert").children(message),
          buttonView(h, "Dismiss", SharingMessage.ClickedDismissRefusal()),
        ),
    Refreshing: () =>
      h.p.attr("role", "status").attr("data-working", "").children("Updating the list..."),
    Working: ({ label }) => h.p.attr("role", "status").attr("data-working", "").children(label),
  });

/** The open dialog: the explanation, and for a manager the controls. */
const openView = (h: Html.H<Message>, open: Open) => {
  const isEnabled = isFree(open.step);
  const isManager = canManage(open.subject);
  return Array.flatten([
    [
      memberAccessView(h, open.subject, isEnabled),
      isManager
        ? null
        : h.p
            .attr("data-your-access", "")
            .children(`You can ${VERBS[open.subject.access]} this PRD.`),
    ],
    Option.match(open.maybeRoster, {
      onNone: () => [],
      onSome: (roster) => rosterView(h, isEnabled, open.subject.memberAccess, roster),
    }),
    [
      isManager ? guestFormView(h, open, isEnabled) : null,
      visibilityView(h, open.subject, open.step, isEnabled),
      stepView(h, open.step),
    ],
  ]);
};

/** The frame every state of the dialog shares: its name, and "Close". */
const frameView = (
  h: Html.H<Message>,
  subject: Subject,
  isClosable: boolean,
  body: View.Input<Message>,
) =>
  h.div
    .class("panel")
    .attr("role", "dialog")
    .attr("aria-label", `Share ${subject.title}`)
    .attr("data-sharing", "")
    .attr("tabindex", "-1")
    .children(
      h.h3.children(`Share ${subject.title}`),
      body,
      h.button
        .class("btn")
        .attr("type", "button")
        .disabled(!isClosable)
        .on("click", sharingMessage(SharingMessage.ClickedClose()))
        .children("Close"),
    );

/**
 * The "Share" dialog of the PRD in the reader: nothing while it is shut. Without `manage` it only
 * explains; the controls are for the people who can use them.
 */
export const sharingDialogView = (h: Html.H<Message>, sharing: Sharing) =>
  Dialog.match(sharing.dialog, {
    Closed: () => null,
    Failed: ({ error, subject }) =>
      frameView(h, subject, true, h.p.attr("role", "alert").children(error)),
    Loading: ({ subject }) =>
      frameView(
        h,
        subject,
        true,
        h.p.attr("role", "status").attr("data-loading", "").children("Loading who has access..."),
      ),
    Open: (open) => frameView(h, open.subject, !isBusy(open.step), openView(h, open)),
  });
