import type { Html } from "@effect/ui/html";

import type { Message } from "../../message.ts";
import { DocumentsMessage } from "../directory.ts";
import { documentsMessage } from "../documents.ts";

/** The docs' page for starting out, which the empty workspace points at. */
export const GETTING_STARTED = "/docs/getting-started/";

/** The docs' page that says how a repository joins a hosted PRD. */
export const CONNECT_DOCS = "/docs/hosted-getting-started/";

/** The command that joins a repository to the PRD at `address`. */
export const connectCommandOf = (address: string): string => `cairn connect ${address}`;

/**
 * A workspace with no PRDs: the two ways to make one, one sentence on what a PRD is, and the page
 * that says how to start.
 */
export const emptyWorkspaceView = (h: Html.H<Message>) =>
  h.section
    .class("panel")
    .attr("data-empty", "workspace")
    .children(
      h.h3.children("No PRDs here yet"),
      h.p.children(
        "A PRD is a markdown document that says what you are building and what done looks like.",
      ),
      h.div
        .class("actions")
        .children(
          h.button
            .class("btn")
            .attr("type", "button")
            .on("click", documentsMessage(DocumentsMessage.ClickedNewPrd()))
            .children("Write a PRD"),
          h.button
            .class("btn")
            .attr("type", "button")
            .on("click", documentsMessage(DocumentsMessage.ClickedImport()))
            .children("Import markdown"),
        ),
      h.a.attr("href", GETTING_STARTED).children("Read the getting started page"),
    );

/**
 * The card beside a PRD that has no plan: the command that connects a repository to this page, to
 * copy, and the page that explains it. `address` is this page's address.
 */
export const connectCardView = (h: Html.H<Message>, address: string, isCopied: boolean) =>
  h.aside
    .class("panel")
    .attr("data-connect-card", "")
    .attr("aria-labelledby", "connect-card-title")
    .children(
      h.h2.id("connect-card-title").children("Connect implementation"),
      h.p.children("Run this in a repository to plan and build this PRD there."),
      h.code.attr("data-connect-command", "").children(connectCommandOf(address)),
      h.div.class("actions").children(
        h.button
          .class("btn")
          .attr("type", "button")
          .on(
            "click",
            documentsMessage(
              DocumentsMessage.ClickedCopyConnect({ command: connectCommandOf(address) }),
            ),
          )
          .children(isCopied ? "Copied" : "Copy command"),
        h.a.attr("href", CONNECT_DOCS).children("How connecting works"),
      ),
    );
