import { atLeast, type DocumentView } from "@prddd/contract/hosted";
import type { Html } from "@effect/ui/html";
import { Option, Predicate } from "effect";

import type { Message } from "../../message.ts";
import type { Model } from "../../model.ts";
import { readerView } from "../../view/readerView.ts";
import { Opened } from "../directory.ts";
import { readerRoute } from "../documents.ts";
import type { HostedModel } from "../model.ts";
import { pathOfRoute } from "../route.ts";
import { SharingMessage } from "../sharing.ts";
import { sharingMessage } from "../sharingUpdate.ts";
import { exportPathOf } from "./documentListView.ts";
import { sharingDialogView } from "./sharingView.ts";
import { connectCardView } from "./emptyView.ts";
import { backlinksView, resolvedLinksOf } from "./backlinksView.ts";
import { planNoticeView } from "./planSourceView.ts";

/** The page's origin, which the connect command names; none where the page has no address. */
const originOf = (): string =>
  Predicate.hasProperty(globalThis, "location") &&
  Predicate.hasProperty(globalThis.location, "origin")
    ? globalThis.location.origin
    : "";

/** The bar over a PRD: its title, and the screens and downloads it offers the person's access. */
const documentBarView = (h: Html.H<Message>, view: DocumentView) => {
  const base = `/w/${view.workspaceId}/d/${view.id}`;
  return h.div
    .class("document-bar")
    .attr("data-document-bar", "")
    .children(
      h.h2.children(view.title),
      atLeast(view.access, "edit")
        ? h.a.class("btn").attr("href", `${base}/edit`).children("Edit")
        : null,
      h.a.class("btn").attr("href", `${base}/history`).children("History"),
      h.a.class("btn").attr("href", exportPathOf(view.id)).attr("download", "").children("Export"),
      h.button
        .class("btn")
        .attr("type", "button")
        .attr("data-share-button", "")
        .on("click", sharingMessage(SharingMessage.ClickedShare()))
        .children("Share"),
    );
};

/**
 * A PRD in the reader. The hosted build never has a plan to show, so the reader draws the PRD
 * alone, with the card that says how to connect an implementation.
 */
export const documentScreenView = (h: Html.H<Message>, model: Model, hosted: HostedModel) =>
  h.section
    .class("hosted-screen")
    .attr("data-screen", "reader")
    .children(
      Opened.match(hosted.documents.opened, {
        Closed: () => null,
        Failed: ({ error }) => h.p.attr("role", "alert").children(error),
        Loading: () =>
          h.p.attr("role", "status").attr("data-loading", "").children("Loading the PRD..."),
        Shown: ({ trace, view }) => [
          documentBarView(h, view),
          // The slot is always drawn, so a notice that arrives does not move the reader.
          h.div.attr("data-plan-slot", "").children(planNoticeView(h, hosted, view)),
          readerView(
            h,
            trace,
            model,
            "",
            Option.some(
              connectCardView(
                h,
                `${originOf()}${pathOfRoute(readerRoute(view.workspaceId, view))}`,
                hosted.documents.isConnectCopied,
              ),
            ),
            resolvedLinksOf(hosted),
            backlinksView(h, hosted),
          ),
          // After the reader, so the dialog opening does not move the PRD pane, which would mount it again.
          sharingDialogView(h, hosted.sharing),
        ],
      }),
    );
