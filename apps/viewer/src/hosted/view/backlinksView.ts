import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, Option } from "effect";

import type { Message } from "../../message.ts";
import type { Rendered } from "../../markdown.ts";
import { DocLinkTarget, DocLinks, DocLinksMessage, NO_RESOLVED } from "../docLinks.ts";
import { docLinksMessage } from "../docLinksUpdate.ts";
import type { HostedModel } from "../model.ts";

// THE LINKS BETWEEN PRDS (spec.hosted-launch.links-between-prds)
//
// A `doc:` link in the PRD as the reader draws it, and the list of the PRDs that link to it under
// the PRD pane's last section.

/** What the renderer is given for the PRD's `doc:` links: what each resolved to, by href. */
export const resolvedLinksOf = (hosted: HostedModel): Readonly<Record<string, DocLinkTarget>> =>
  DocLinks.guards.Shown(hosted.docLinks) ? hosted.docLinks.links : NO_RESOLVED;

/**
 * A `doc:` link that resolved. A readable target is a link to the PRD's route with its title as a
 * tooltip. An unavailable one keeps the author's text and adds a chip, with no title, excerpt or
 * status of the PRD it names.
 */
export const docLinkView = (
  h: Html.H<Message>,
  target: DocLinkTarget,
  text: Rendered<Message>,
): Rendered<Message> =>
  DocLinkTarget.match(target, {
    Readable: ({ path, title }) => [
      h.a
        .class("lnk")
        .attr("href", path)
        .attr("title", title)
        .attr("data-doc-link", "readable")
        .children(text),
    ],
    Unavailable: () => [
      h.span
        .attr("data-doc-link", "unavailable")
        .children(text, " ", h.span.class("chip").attr("data-no-access", "").children("No access")),
    ],
  });

/**
 * The PRDs the caller can read that link to this one, under the PRD pane's last section. Nothing
 * while they load or when there are none; a line with "Try again" when they did not arrive.
 */
export const backlinksView = (
  h: Html.H<Message>,
  hosted: HostedModel,
): View.Children<Message, never> =>
  DocLinks.match(hosted.docLinks, {
    Failed: ({ error }) => [
      h.div
        .class("panel")
        .attr("role", "status")
        .attr("data-backlinks", "unchecked")
        .children(
          h.p.children(`The links of this PRD could not be loaded: ${error}`),
          h.button
            .attr("type", "button")
            .class("btn")
            .attr("data-backlinks-retry", "")
            .on("click", docLinksMessage(DocLinksMessage.ClickedRetryDocLinks()))
            .children("Try again"),
        ),
    ],
    Idle: () => [],
    Loading: () => [],
    Shown: ({ backlinks }) =>
      Array.match(backlinks, {
        onEmpty: () => [],
        onNonEmpty: (items) => [
          h.nav
            .attr("aria-label", "Backlinks")
            .attr("data-backlinks", "")
            .children(
              h.h3.children("Linked from"),
              h.ul.children(
                Array.map(items, (item) =>
                  h.li.children(
                    h.a.class("lnk").attr("href", item.path).children(item.title),
                    Option.match(Option.fromNullOr(item.sectionTitle), {
                      onNone: () => null,
                      onSome: (section) => ` (${section})`,
                    }),
                  ),
                ),
              ),
            ),
        ],
      }),
  });
