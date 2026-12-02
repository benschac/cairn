import { atLeast, type DocumentView } from "@prddd/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Option, Predicate } from "effect";

import { hostedMessage, type Message } from "../../message.ts";
import type { Model } from "../../model.ts";
import { readerView } from "../../view/readerView.ts";
import { NOT_AVAILABLE, Opened } from "../directory.ts";
import { readerRoute } from "../documents.ts";
import { isOpenAt } from "../guard.ts";
import { HostedMessage } from "../message.ts";
import type { HostedModel } from "../model.ts";
import { pathOfRoute } from "../route.ts";
import { SharingMessage } from "../sharing.ts";
import { sharingMessage } from "../sharingUpdate.ts";
import { exportPathOf } from "./documentListView.ts";
import { sharingDialogView } from "./sharingView.ts";
import { connectCardView } from "./emptyView.ts";
import { backlinksView, resolvedLinksOf } from "./backlinksView.ts";
import { discussionViewOf, threadsNoticeView } from "./threadView.ts";
import { planNoticeView } from "./planSourceView.ts";

/** The page's origin, which the connect command names; none where the page has no address. */
const originOf = (): string =>
  Predicate.hasProperty(globalThis, "location") &&
  Predicate.hasProperty(globalThis.location, "origin")
    ? globalThis.location.origin
    : "";

/**
 * The bar over a PRD: its title, and the screens and downloads it offers the person's access.
 * History and Share are for a person signed in, so a visitor with no account is offered Export alone.
 */
const documentBarView = (h: Html.H<Message>, view: DocumentView, isVisitor: boolean) => {
  const base = `/w/${view.workspaceId}/d/${view.id}`;
  return h.div
    .class("document-bar")
    .attr("data-document-bar", "")
    .children(
      h.h2.children(view.title),
      atLeast(view.access, "edit")
        ? h.a.class("btn").attr("href", `${base}/edit`).children("Edit")
        : null,
      isVisitor ? null : h.a.class("btn").attr("href", `${base}/history`).children("History"),
      h.a.class("btn").attr("href", exportPathOf(view.id)).attr("download", "").children("Export"),
      isVisitor
        ? null
        : h.button
            .class("btn")
            .attr("type", "button")
            .attr("data-share-button", "")
            .on("click", sharingMessage(SharingMessage.ClickedShare()))
            .children("Share"),
    );
};

/**
 * What a visitor with no account is told of a PRD it cannot read: that it is not available, and
 * how to sign in, and nothing of the document, not even its title.
 */
const notAvailableView = (h: Html.H<Message>) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", "reader")
    .attr("data-unavailable", "")
    .children(
      h.h2.children(NOT_AVAILABLE),
      h.button
        .class("btn")
        .attr("type", "button")
        .attr("data-not-available-sign-in", "")
        .on("click", hostedMessage(HostedMessage.ClickedSignIn()))
        .children("Sign in"),
    );

/**
 * A PRD in the reader. The hosted build never has a plan to show, so the reader draws the PRD
 * alone, with the card that says how to connect an implementation. A visitor with no account
 * reads a public PRD without that card, and is told `Not available` of any other.
 */
export const documentScreenView = (h: Html.H<Message>, model: Model, hosted: HostedModel) => {
  const isVisitor = isOpenAt(hosted.maybeRoute, hosted.account);
  return Opened.match(hosted.documents.opened, {
    Closed: () => h.section.class("hosted-screen").attr("data-screen", "reader"),
    // A load that failed says why, to a visitor too: only a refusal is `Unavailable`.
    Failed: ({ error }) =>
      h.section
        .class("hosted-screen")
        .attr("data-screen", "reader")
        .children(h.p.attr("role", "alert").children(error)),
    Loading: () => {
      const loading = h.p
        .attr("role", "status")
        .attr("data-loading", "")
        .children("Loading the PRD...");
      // The server's article stays until the PRD that replaces it has arrived.
      return isVisitor
        ? h.section.class("hosted-screen").children(loading)
        : h.section.class("hosted-screen").attr("data-screen", "reader").children(loading);
    },
    Shown: ({ trace, view }) =>
      h.section
        .class("hosted-screen")
        .attr("data-screen", "reader")
        .children(
          documentBarView(h, view, isVisitor),
          // The slot is always drawn, so a notice that arrives does not move the reader.
          h.div.attr("data-plan-slot", "").children(planNoticeView(h, hosted, view)),
          threadsNoticeView(h, hosted),
          readerView(
            h,
            trace,
            model,
            "",
            // The PRD alone; a visitor has nothing to connect, so no card.
            {
              _tag: "PrdOnly",
              maybeCard: isVisitor
                ? Option.none()
                : Option.some(
                    connectCardView(
                      h,
                      `${originOf()}${pathOfRoute(readerRoute(view.workspaceId, view))}`,
                      hosted.documents.isConnectCopied,
                    ),
                  ),
            },
            resolvedLinksOf(hosted),
            backlinksView(h, hosted),
            discussionViewOf(h, hosted, trace, view),
          ),
          // After the reader, so the dialog opening does not move the PRD pane, which would mount it again.
          sharingDialogView(h, hosted.sharing),
        ),
    Unavailable: () => notAvailableView(h),
  });
};
