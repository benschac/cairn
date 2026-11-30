import { Html, HtmlServer } from "@effect/ui/html";
import type { ThreadView, ResolvedLink } from "@prddd/contract/hosted";
import { Array, Effect, Option, Schema } from "effect";
import { parseDocHref } from "@prddd/core/doc-links";
import { slugOfTitle } from "@prddd/core/document-title";
import { renderMarkdown } from "./markdown-renderer.ts";

export const publicArticle = Effect.fn("publicArticle")(function* (
  markdown: string,
  threads: readonly ThreadView[],
  links: readonly ResolvedLink[] = [],
) {
  const component = Html.component({
    name: "PublicDocument",
    model: Schema.Struct({}),
    message: Schema.Never,
  }).make({
    init: () => ({}),
    update: () => ({}),
    view: (h) =>
      h.article.children(
        renderMarkdown(markdown, h, {
          docLink: (href, text) =>
            Option.map(parseDocHref(href), ({ target, section }) => {
              const resolved = Array.findFirst(links, (l) => l.href === href);
              if (
                Option.isSome(resolved) &&
                resolved.value.state === "readable" &&
                resolved.value.workspaceId !== undefined
              ) {
                const link = resolved.value;
                const path = `/w/${link.workspaceId}/d/${target}-${slugOfTitle(link.title)}${section === null ? "" : "/section/" + section}`;
                return [h.a.attr("href", path).attr("title", link.title).children(text)];
              }
              return [
                h.span
                  .attr("data-doc-link", "unavailable")
                  .children(text, " ", h.span.class("chip").children("No access")),
              ];
            }),
        }),
        h.ul
          .attr("aria-label", "Discussion")
          .children(
            Array.flatMap(threads, (thread) =>
              Array.map(thread.comments, (comment) =>
                h.li.children(
                  h.strong.children(comment.author.name),
                  renderMarkdown(comment.body, h),
                ),
              ),
            ),
          ),
      ),
  });
  const { html } = yield* HtmlServer.renderToHtml(component, {});
  return html;
});
