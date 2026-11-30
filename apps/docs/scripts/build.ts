import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Array, Effect, FileSystem, Option, Path, Schema, String } from "effect";
import {
  brokenPageLinks,
  pageHref,
  searchPagesOf,
  SearchPages,
  type Page,
} from "../src/content.ts";
import { renderPage } from "../src/page.ts";
import { checkPages } from "./check-pages.ts";
import { agentToolsTable, referencePages } from "./reference.ts";

export const buildDocs = Effect.fn("buildDocs")(function* (root: string, demoOrigin = "") {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, "pages");
  const output = path.join(root, "dist");
  const names = yield* fs
    .readDirectory(directory)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
  const guides = yield* Effect.forEach(
    Array.sort(Array.filter(names, String.endsWith(".md")), String.Order),
    (file) =>
      Effect.gen(function* () {
        const source = yield* fs.readFileString(path.join(directory, file));
        const markdown =
          file === "10-agents.md"
            ? Array.join(String.split("<!-- agent-tools -->")(source), agentToolsTable())
            : source;
        const title = /^#\s+(.+?)\s*$/mu.exec(markdown)?.[1];
        if (title === undefined) return yield* Effect.fail(`${file} needs a page title`);
        return {
          file,
          slug: String.replace(/\.md$/u, "")(String.replace(/^\d+-/u, "")(file)),
          title,
          markdown,
        };
      }),
  );
  const refs = yield* referencePages();
  const pages: ReadonlyArray<Page> = Array.appendAll(guides, refs);
  yield* checkPages(
    Array.appendAll(
      guides,
      Array.map(refs, (page) => ({ markdown: page.markdown, file: page.slug })),
    ),
  );
  const broken = brokenPageLinks(pages);
  if (Array.isReadonlyArrayNonEmpty(broken)) return yield* Effect.fail(Array.join(broken, "\n"));
  const routes = Array.map(pages, (p) => pageHref(p.slug));
  if (Array.length(Array.dedupe(routes)) !== Array.length(routes))
    return yield* Effect.fail("Duplicate docs page slug");
  const home = yield* Option.match(Array.head(pages), {
    onNone: () => Effect.fail("No docs pages"),
    onSome: Effect.succeed,
  });
  yield* fs.makeDirectory(output, { recursive: true });
  const json = yield* Schema.encodeEffect(Schema.fromJsonString(SearchPages))(searchPagesOf(pages));
  yield* fs.writeFileString(path.join(output, "search.json"), json);
  yield* Effect.forEach(pages, (page) =>
    Effect.gen(function* () {
      if (!/^[a-z0-9][a-z0-9.-]*(?:\/[a-z0-9][a-z0-9.-]*)*$/u.test(page.slug))
        return yield* Effect.fail(`Invalid page slug ${page.slug}`);
      const target = path.join(output, page.slug);
      yield* fs.makeDirectory(target, { recursive: true });
      if (page.slug === "agents/tools")
        yield* fs.writeFileString(path.join(output, "agents/tools.md"), page.markdown);
      const html = yield* renderPage(page, pages, demoOrigin);
      yield* fs.writeFileString(path.join(target, "index.html"), html);
      if (page.slug === home.slug) {
        const landing = yield* renderPage(page, pages, demoOrigin, "/docs/");
        yield* fs.writeFileString(path.join(output, "index.html"), landing);
      }
      return yield* Effect.void;
    }),
  );
  return yield* Effect.void;
});
if (import.meta.main)
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* path.fromFileUrl(new URL("../", import.meta.url));
    if (Array.contains(process.argv, "--development")) {
      const { loadEnv } = yield* Effect.promise(() => import("vite"));
      const env = loadEnv("development", root, "VITE_");
      return yield* buildDocs(root, env.VITE_DEMO_ORIGIN);
    }
    return yield* buildDocs(root);
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
