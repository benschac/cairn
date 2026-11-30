import type { Html } from "@effect/ui/html";
import { decodeLink, LinkFromPath } from "@prddd/contract";
import { documentOf } from "@prddd/viewer/markdown";
import { Array, Effect, HashMap, Predicate, Result, Schema, String } from "effect";
import type { Page } from "./content.ts";

type Tree = ReturnType<typeof documentOf>["tree"];
const fences = (node: Tree | Tree["children"][number], language: string): ReadonlyArray<string> =>
  node.type === "code" && node.lang === language
    ? [node.value]
    : Predicate.hasProperty(node, "children")
      ? Array.flatMap(node.children, (child) => fences(child, language))
      : [];

export const pageFences = (page: Page, language: string) =>
  fences(documentOf(page.markdown).tree, language);

/** Resolve embeds before rendering: an Effect UI view boundary recovers from exceptions. */
export const viewerEmbeds = Effect.fn("viewerEmbeds")(function* (page: Page, origin: string) {
  const sources = pageFences(page, "prddd-viewer");
  let base = "";
  if (String.isNonEmpty(origin)) {
    const url = URL.parse(origin);
    if (
      url === null ||
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== ""
    )
      return yield* Effect.fail(`${page.slug}: VITE_DEMO_ORIGIN must be an HTTP or HTTPS origin`);
    base = url.origin;
  }
  const entries = yield* Effect.forEach(sources, (source) =>
    Effect.gen(function* () {
      const decoded = decodeLink(String.trim(source));
      if (Result.isFailure(decoded))
        return yield* Effect.fail(`${page.slug}: ${decoded.failure.message}`);
      const path = yield* Schema.encodeEffect(LinkFromPath)(decoded.success);
      return [source, path] as const;
    }),
  );
  const paths = HashMap.fromIterable(entries);
  return (h: Html.H<never>) => (source: string) => {
    const path = HashMap.getUnsafe(paths, source);
    const href = `${base}${path}`;
    return h.div.children(
      h.p.children(h.a.attr("href", href).children("Open this example in the full viewer")),
      h.iframe
        .attr("src", href)
        .attr("height", "640")
        .attr("loading", "lazy")
        .attr("title", `Demo viewer at ${path}`),
    );
  };
});
