import { Html, HtmlServer } from "@effect/ui/html";
import type { ThreadView } from "@prddd/contract/hosted";
import { Array, Effect, Schema } from "effect";
import { renderMarkdown } from "./markdown-renderer.ts";

export const publicArticle = Effect.fn("publicArticle")(function* (
  markdown: string,
  threads: readonly ThreadView[],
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
        renderMarkdown(markdown, h),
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
