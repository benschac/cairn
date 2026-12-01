import { Html, HtmlServer } from "@effect/ui/html";
import { drawDiagram } from "@prddd/viewer/diagram";
import { renderMarkdown } from "@prddd/viewer/markdown";
import { Array, Effect, HashMap, Schema, String } from "effect";
import { pageFences, viewerEmbeds } from "./viewerEmbed.ts";
import { type Page, pageHref } from "./content.ts";

export const renderPage = Effect.fn("renderPage")(function* (
  page: Page,
  pages: ReadonlyArray<Page>,
  demoOrigin = "",
  route = pageHref(page.slug),
) {
  const fence = yield* viewerEmbeds(page, demoOrigin);
  const diagrams = yield* Effect.forEach(Array.dedupe(pageFences(page, "mermaid")), (source) =>
    drawDiagram(source, 0).pipe(
      Effect.map(
        (svg) => [source, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`] as const,
      ),
      Effect.mapError((message) => `${page.slug}: ${message}`),
    ),
  ).pipe(Effect.map(HashMap.fromIterable));
  const component = Html.component({
    name: "DocsPage",
    model: Schema.Struct({}),
    message: Schema.Never,
  }).make({
    init: () => ({}),
    update: () => ({}),
    view: (h) => {
      const section = (label: string, entries: ReadonlyArray<Page>) =>
        Array.isReadonlyArrayEmpty(entries)
          ? []
          : [
              h.h2.children(label),
              h.ul.children(
                Array.map(entries, (entry) =>
                  h.li.children(
                    h.a
                      .attr("href", pageHref(entry.slug))
                      .attr("aria-current", entry.slug === page.slug ? "page" : undefined)
                      .children(entry.title),
                  ),
                ),
              ),
            ];
      return h.div.children(
        h.a.class("skip").attr("href", `${route}#content`).children("Skip to content"),
        h.header.children(
          h.a.class("brand").attr("href", "/docs/").children("prddd", h.span.children("Docs")),
          h.a.attr("href", "/").children("Open viewer ↗"),
        ),
        h.div.class("layout").children(
          h.aside.children(
            h.label.attr("for", "docs-search").children("Search documentation"),
            h.input
              .id("docs-search")
              .attr("type", "search")
              .attr("disabled", "")
              .attr("placeholder", "Search pages and commands"),
            h.div.id("search-results").attr("aria-live", "polite"),
            h.nav.attr("aria-label", "Documentation").children(
              section(
                "Guides",
                Array.filter(pages, (p) => !String.startsWith("reference/")(p.slug)),
              ),
              section(
                "CLI reference",
                Array.filter(pages, (p) => String.startsWith("reference/cli/")(p.slug)),
              ),
              section(
                "File reference",
                Array.filter(pages, (p) => String.startsWith("reference/files/")(p.slug)),
              ),
              section(
                "JavaScript API",
                Array.filter(pages, (p) => String.startsWith("reference/js")(p.slug)),
              ),
            ),
          ),
          h.main
            .id("content")
            .attr("tabindex", "-1")
            .class("prose")
            .children(
              renderMarkdown(page.markdown, h, {
                diagramView: (source) =>
                  h.figure
                    .class("diagram light-only")
                    .children(
                      h.img.attr("src", HashMap.getUnsafe(diagrams, source)).attr("alt", "Diagram"),
                      h.details.children(
                        h.summary.children("Diagram source"),
                        h.pre.children(source),
                      ),
                    ),
                fenceViews: { "prddd-viewer": fence(h) },
              }),
            ),
        ),
      );
    },
  });
  return yield* HtmlServer.renderToHtml(component, {}).pipe(
    Effect.map(
      ({ html }) =>
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="${pageHref(page.slug)}"><title>${String.replaceAll(">", "&gt;")(String.replaceAll("<", "&lt;")(String.replaceAll("&", "&amp;")(page.title)))} · prddd Docs</title><link rel="stylesheet" href="/docs/assets/docs.css"><script type="module" src="/docs/assets/search.js"></script></head><body>${html}</body></html>`,
    ),
  );
});
