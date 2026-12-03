import type { Html } from "@effect/ui/html";
import { Array, Match } from "effect";

import { hostedMessage, type Message } from "../../message.ts";
import { HostedMessage } from "../message.ts";
import { SignInStatus, WAYS, type Provider, type Way } from "../model.ts";

const EMAIL_FIELD_ID = "sign-in-email";

/** What the last request left to say: that a link was sent, or why a way did not go through. */
const statusView = (h: Html.H<Message>, status: SignInStatus) =>
  SignInStatus.match(status, {
    Asking: () => null,
    Confirming: () =>
      h.p
        .attr("role", "status")
        .attr("data-cloudflare-link-sent", "")
        .children(
          "We sent a link to the email on your Cloudflare account. Open it in this browser to finish signing in. It works once and expires in five minutes.",
        ),
    Idle: () => null,
    Refused: ({ message }) => h.p.attr("role", "alert").children(message),
    Sent: ({ email }) =>
      h.p
        .attr("role", "status")
        .attr("data-link-sent", "")
        .children(`We sent a link to ${email}. It works once and expires in five minutes.`),
  });

/** A way in that goes through a provider's page: one button. */
const providerView = (h: Html.H<Message>, provider: Provider, isAsking: boolean) =>
  h.button
    .class("btn")
    .attr("type", "button")
    .attr("data-way", provider)
    .disabled(isAsking)
    .on("click", hostedMessage(HostedMessage.ClickedSignInWith({ provider })))
    .children(WAYS[provider].label);

/** The way in by an emailed link: the address, and the button that asks for the link. */
const emailView = (h: Html.H<Message>, email: string, isAsking: boolean) =>
  h.form
    .class("field")
    .attr("data-way", "email")
    .on("submit", hostedMessage(HostedMessage.SubmittedEmail()))
    .children(
      h.label.attr("for", EMAIL_FIELD_ID).children("Email"),
      h.input
        .id(EMAIL_FIELD_ID)
        .attr("type", "email")
        .attr("autocomplete", "email")
        .value(email)
        .disabled(isAsking)
        .on("input", ({ value }) => hostedMessage(HostedMessage.ChangedEmail({ email: value }))),
      h.button.class("btn").attr("type", "submit").disabled(isAsking).children(WAYS.email.label),
    );

const wayView = (h: Html.H<Message>, way: Way, email: string, isAsking: boolean) =>
  Match.value(way).pipe(
    Match.when("email", () => emailView(h, email, isAsking)),
    Match.orElse((provider) => providerView(h, provider, isAsking)),
  );

/**
 * The screen a signed-out person sees at every address. It draws each way in from `ways`, which is
 * the ways the server has turned on, so it offers no way that would be refused.
 */
export const signInView = (
  h: Html.H<Message>,
  account: {
    readonly email: string;
    readonly status: SignInStatus;
    readonly ways: ReadonlyArray<Way>;
  },
) =>
  h.section
    .class("panel")
    .attr("data-sign-in", "")
    .children(
      h.h2.children("Sign in to prddd"),
      statusView(h, account.status),
      Array.match(account.ways, {
        onEmpty: () => h.p.attr("role", "status").children("No way in is turned on here."),
        onNonEmpty: (ways) =>
          Array.map(ways, (way) =>
            wayView(h, way, account.email, SignInStatus.guards.Asking(account.status)),
          ),
      }),
    );
