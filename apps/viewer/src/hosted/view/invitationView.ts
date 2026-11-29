import type { Html } from "@effect/ui/html";
import { Option } from "effect";

import type { Message } from "../../message.ts";
import { InvitationScreen, SettingsMessage, type InvitationOffer } from "../settings.ts";
import { destinationOf, settingsMessage } from "../settingsUpdate.ts";

/** What the invitation grants, in a sentence. */
export const offerText = (offer: InvitationOffer): string =>
  offer.kind === "workspace"
    ? `You are invited to join ${offer.workspaceName} as ${offer.role === "admin" ? "an admin" : "a member"}.`
    : `You are invited to ${offer.access === "read" ? "read" : "read and comment on"} "${offer.documentTitle}" in ${offer.workspaceName}.`;

/** What a signed-out person at `/invite/<token>` sees above the sign-in screen: sign in first, with the address it was sent to. */
export const inviteSignInNoteView = (h: Html.H<Message>) =>
  h.p
    .attr("role", "status")
    .attr("data-invite-sign-in", "")
    .children(
      "Sign in to see this invitation and accept it. It was sent to one address: sign in with that one.",
    );

/**
 * `/invite/<token>`, for a signed-in person: what the invitation grants and "Accept". A refusal,
 * such as `This invitation was sent to another address.`, is shown in the API's own words.
 */
export const invitationScreenView = (h: Html.H<Message>, invitation: InvitationScreen) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", "invitation")
    .children(
      h.h2.children("Invitation"),
      InvitationScreen.match(invitation, {
        Accepted: ({ offer }) =>
          h.p
            .attr("role", "status")
            .attr("data-accepted", "")
            .children(
              `You joined ${offer.workspaceName}. `,
              h.a.attr("href", destinationOf(offer)).children("Open it"),
            ),
        Failed: ({ message }) =>
          h.p.attr("role", "alert").attr("data-refused", "").children(message),
        Idle: () => null,
        Loading: () =>
          h.p.attr("role", "status").attr("data-loading", "").children("Loading the invitation..."),
        Offered: ({ isAccepting, maybeRefusal, offer }) => [
          h.p.attr("data-offer", "").children(offerText(offer)),
          Option.getOrUndefined(
            Option.map(maybeRefusal, (refusal) =>
              h.p.attr("role", "alert").attr("data-refused", "").children(refusal),
            ),
          ),
          h.button
            .class("btn")
            .attr("type", "button")
            .disabled(isAccepting)
            .on("click", settingsMessage(SettingsMessage.ClickedAcceptInvitation()))
            .children("Accept"),
        ],
      }),
    );
