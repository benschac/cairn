import { Access, Invitation, MemberAccess, atLeast } from "@cairn/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Array, Schema } from "effect";

import { Rejection } from "./settings.ts";

// THE SHARING DIALOG (spec.hosted-launch.sharing-dialog)
//
// What the "Share" dialog of a PRD holds, and every fact about it, in one place:
// `HostedModel.sharing` is one field and `HostedMessage.Sharing` one case, so the screens that come
// after this one add their own beside them without editing these.

// WHAT THE ROUTES ANSWER

/** Whether a PRD is open to anyone with the address, or only to the people policy lets in. */
export const Visibility = Schema.Literals(["private", "public"]);
export type Visibility = typeof Visibility.Type;

/** What a guest can be given: a guest's grant is capped at `comment`. */
export const GuestAccess = Schema.Literals(["read", "comment"]);
export type GuestAccess = typeof GuestAccess.Type;

/** Why a person has the access the dialog lists: their role, the members' access, or a grant made to them. */
export const Reason = Schema.Literals(["owner", "admin", "member-access", "invited"]);
export type Reason = typeof Reason.Type;

/**
 * One person the dialog lists: a member or a guest, with the level they have and why. A member the
 * members' access gives nothing, and who has no grant, is listed with `none`, so a manager can give
 * them a level without widening the access of everyone.
 */
export const Person = Schema.Struct({
  access: Schema.Union([Access, Schema.Literal("none")]),
  email: Schema.String,
  kind: Schema.Literals(["member", "guest"]),
  name: Schema.String,
  reason: Reason,
  userId: Schema.String,
});

/**
 * What `GET /api/documents/:id/access` returns. The spec says what it answers (who can read, comment,
 * edit or manage, and why) and gives no shape, so this is the smallest one the dialog needs: the
 * people with a standing of their own on the PRD, the guest invitations still to answer, and what
 * every member has and whether the PRD is public as the server holds them now, which the reader's
 * earlier copy of the PRD may no longer say.
 */
export const AccessReply = Schema.Struct({
  invitations: Schema.Array(Invitation),
  memberAccess: MemberAccess,
  people: Schema.Array(Person),
  visibility: Visibility,
});

/** What the dialog lists once it has arrived. */
export const Roster = Schema.toType(AccessReply);
export type Roster = typeof Roster.Type;

/** What `POST /api/documents/:id/invitations` takes. */
export const GuestBody = Schema.Struct({ access: GuestAccess, email: Schema.NonEmptyString });

/** What `PUT /api/documents/:id/grants/:user` takes. */
export const GrantBody = Schema.Struct({ access: Access });

/** What `PUT /api/documents/:id/member-access` takes. */
export const MemberAccessBody = Schema.Struct({ memberAccess: MemberAccess });

/**
 * What `PATCH /api/documents/:id/visibility` takes. Only a request that says the person has seen what
 * becomes public can make a PRD public: `acknowledged` is the literal `true`, so no other value is sent.
 */
export const VisibilityBody = Schema.Union([
  Schema.Struct({ acknowledged: Schema.Literal(true), visibility: Schema.Literal("public") }),
  Schema.Struct({ visibility: Schema.Literal("private") }),
]);

/**
 * The levels a person's menu offers. A guest's grant is capped at `comment`. A member has the greater
 * of their grant and what every member has, so a level below the members' would change nothing and
 * is not offered.
 */
export const levelsFor = (
  person: { readonly kind: "guest" | "member" },
  memberAccess: MemberAccess,
): ReadonlyArray<Access> =>
  person.kind === "guest"
    ? GuestAccess.literals
    : memberAccess === "none"
      ? Access.literals
      : Array.filter(Access.literals, (level) => atLeast(level, memberAccess));

/**
 * Whether a person's level is the dialog's to change: an owner and an admin have `manage` from their
 * role, so only a member's or a guest's grant can be set or taken away.
 */
export const mayChangeLevel = (person: { readonly reason: Reason }): boolean =>
  person.reason === "member-access" || person.reason === "invited";

// THE DIALOG

/** The PRD the dialog is about, as the reader held it when "Share" was clicked, kept current as it changes. */
export const Subject = Schema.Struct({
  access: Access,
  id: Schema.String,
  memberAccess: MemberAccess,
  title: Schema.String,
  visibility: Visibility,
  workspaceName: Schema.Option(Schema.String),
});
export type Subject = typeof Subject.Type;

/**
 * What the dialog is asking or showing besides the lists. `ConfirmingPublic` and `ConfirmingPrivate`
 * are the first step of a change of visibility: nothing is sent until the second.
 */
export const Step = UiSchema.TaggedEnum({
  ConfirmingPrivate: {},
  ConfirmingPublic: {},
  Idle: {},
  /** A request the server refused, in its own words. */
  Refused: { message: Schema.String },
  /** What a change left: the list is asked for again, which the answer to request `request` ends. */
  Refreshing: { request: Schema.Int },
  /** A request is out, the one numbered `request`. Another cannot start. */
  Working: { label: Schema.String, request: Schema.Int },
});
export type Step = typeof Step.Type;

/** Whether a request is out or the list is on its way, so the dialog stays until it answers. */
export const isBusy = (step: Step): boolean =>
  Step.guards.Working(step) || Step.guards.Refreshing(step);

/** Whether a request may start: nothing is out, no list is on its way and no step waits to be taken. */
export const isFree = (step: Step): boolean => Step.guards.Idle(step) || Step.guards.Refused(step);

/**
 * The dialog: shut, asking who has access, unable to, or open. A person without `manage` is shown
 * what the reader holds and nothing more, so their dialog has no roster.
 */
export const Dialog = UiSchema.TaggedEnum({
  Closed: {},
  Failed: { error: Schema.String, subject: Subject },
  Loading: { request: Schema.Int, subject: Subject },
  Open: {
    guestAccess: GuestAccess,
    guestEmail: Schema.String,
    maybeRoster: Schema.Option(Roster),
    step: Step,
    subject: Subject,
  },
});
export type Dialog = typeof Dialog.Type;

/** The dialog while it is open. */
export type Open = Extract<Dialog, { readonly _tag: "Open" }>;

/**
 * What the hosted build holds for sharing: the dialog, and how many requests it has sent in the
 * page's life. Each request, and the answer to it, carries its number, so an answer to a request of
 * a dialog that was shut, or of an earlier one, cannot settle the one that is waiting now.
 */
export const Sharing = Schema.Struct({ dialog: Dialog, requests: Schema.Int });
export type Sharing = typeof Sharing.Type;

/** A hosted build that has opened no dialog. */
export const NO_SHARING: Sharing = { dialog: Dialog.Closed(), requests: 0 };

/** The same, with the dialog shut: the count stays, so a late answer still has no request to settle. */
export const shutSharing = (sharing: Sharing): Sharing => ({
  dialog: Dialog.Closed(),
  requests: sharing.requests,
});

// THE MESSAGES

/** What happens in the sharing dialog, named as facts. */
export const SharingMessage = UiSchema.TaggedEnum({
  /** The guest form's level changed. */
  ChangedGuestAccess: { access: GuestAccess },
  /** The guest form's address changed. */
  ChangedGuestEmail: { email: Schema.String },
  /** The menu of what every member has chose a level. */
  ChangedMemberAccess: { memberAccess: MemberAccess },
  /** A person's level menu chose a level. */
  ChangedPersonAccess: { access: Access, userId: Schema.String },
  /** "Cancel" in a step of changing visibility. */
  ClickedCancelStep: {},
  /** "Close". */
  ClickedClose: {},
  /** "Make private" in the second step. */
  ClickedConfirmPrivate: {},
  /** "Make public" in the second step. */
  ClickedConfirmPublic: {},
  /** Focus moved to the dialog, or back to "Share"; nothing else follows. */
  CompletedFocus: {},
  /** "Dismiss" on a refusal. */
  ClickedDismissRefusal: {},
  /** "Make private…", the first step. */
  ClickedMakePrivate: {},
  /** "Make public…", the first step. */
  ClickedMakePublic: {},
  /** "Remove" on a person. */
  ClickedRemovePerson: { userId: Schema.String },
  /** "Share" on the document bar. */
  ClickedShare: {},
  /** `DELETE` or `PUT` of a grant: done, or why not. */
  SettledChangeGrant: {
    document: Schema.String,
    request: Schema.Int,
    result: Schema.Result(Schema.Void, Rejection),
  },
  /** `POST /api/documents/:id/invitations`: the pending invitation, or why not. */
  SettledInviteGuest: {
    document: Schema.String,
    request: Schema.Int,
    result: Schema.Result(Schema.toType(Invitation), Rejection),
  },
  /** `GET /api/documents/:id/access`: who has access, or why it did not load. */
  SettledLoadAccess: {
    document: Schema.String,
    request: Schema.Int,
    result: Schema.Result(Roster, Rejection),
  },
  /** `PUT /api/documents/:id/member-access`: done, or why not. */
  SettledSetMemberAccess: {
    document: Schema.String,
    memberAccess: MemberAccess,
    request: Schema.Int,
    result: Schema.Result(Schema.Void, Rejection),
  },
  /** `PATCH /api/documents/:id/visibility`: done, or why not. */
  SettledSetVisibility: {
    document: Schema.String,
    request: Schema.Int,
    result: Schema.Result(Schema.Void, Rejection),
    visibility: Visibility,
  },
  /** "Invite a guest", or Enter in the address field. */
  SubmittedGuest: {},
});
export type SharingMessage = typeof SharingMessage.Type;
