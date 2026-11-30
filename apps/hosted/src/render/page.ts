import { slugOfTitle } from "@prddd/core/document-title";
import { Array, String } from "effect";
import type { PublicEntry } from "@prddd/contract/hosted";

export const escapeHtml = (text: string) =>
  String.replaceAll(
    "'",
    "&#39;",
  )(
    String.replaceAll(
      '"',
      "&quot;",
    )(
      String.replaceAll(
        ">",
        "&gt;",
      )(String.replaceAll("<", "&lt;")(String.replaceAll("&", "&amp;")(text))),
    ),
  );
export const docPath = (entry: Pick<PublicEntry, "id" | "workspaceId" | "title">) =>
  `/w/${entry.workspaceId}/d/${entry.id}-${slugOfTitle(entry.title)}`;
export const unavailable =
  '<!doctype html><html lang="en"><head><meta name="robots" content="noindex"><title>Not available</title></head><body><main><h1>Not available</h1></main></body></html>';
const meta = (name: string, content: string) =>
  `<meta ${String.startsWith("og:")(name) ? "property" : "name"}="${name}" content="${escapeHtml(content)}">`;
export const publicHead = (title: string, description: string, url: string, image: string | null) =>
  `<title>${escapeHtml(title)}</title>${meta("description", description)}${meta("og:title", title)}${meta("og:description", description)}${meta("og:url", url)}${meta("og:type", "article")}${image === null ? "" : meta("og:image", image)}${meta("twitter:card", "summary_large_image")}<link rel="canonical" href="${escapeHtml(url)}">`;
export const discoverPage = (entries: readonly PublicEntry[]) =>
  `<!doctype html><html lang="en"><head><title>Explore public PRDs</title></head><body><main><h1>Explore public PRDs</h1><form action="/explore"><label for="q">Find public PRDs</label><input id="q" name="q" type="search"><button>Search</button></form><ul>${Array.join(
    Array.map(entries, (e) => `<li><a href="${docPath(e)}">${escapeHtml(e.title)}</a></li>`),
    "",
  )}</ul></main></body></html>`;
