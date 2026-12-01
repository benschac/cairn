import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { supportHref } from "@prddd/contract/hosted";
import {
  Array,
  Config,
  ConfigProvider,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  String,
} from "effect";
import {
  brokenPageLinks,
  pageHref,
  searchPagesOf,
  SearchPages,
  type Page,
} from "../src/content.ts";
import { renderPage } from "../src/page.ts";
import { checkPages } from "./check-pages.ts";
import { apiPage } from "./api.ts";
import { agentToolsTable, referencePages, type ReferencePage } from "./reference.ts";

/** `generated` holds pages made outside this build, such as the JavaScript API page docgen writes. */
export const buildDocs = Effect.fn("buildDocs")(function* (
  root: string,
  demoOrigin = "",
  generated: ReadonlyArray<ReferencePage> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configured = yield* Config.option(Config.String("PRDDD_SUPPORT"));
  const operator = yield* Option.match(configured, {
    onNone: () => Effect.succeed("Self-hosted deployments use the same issue tracker by default."),
    onSome: (value) =>
      Option.match(supportHref(value), {
        onNone: () => Effect.fail("PRDDD_SUPPORT must be an email address or HTTPS URL."),
        onSome: (href) =>
          Effect.succeed(
            "Contact [support for this deployment](<" +
              String.replaceAll("&", "&amp;")(href) +
              ">) for help with your workspace.",
          ),
      }),
  });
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
          file === "14-support.md"
            ? Array.join(String.split("<!-- operator-support -->")(source), operator)
            : file === "10-agents.md"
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
  const references = yield* referencePages();
  const refs = Array.appendAll(references, generated);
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
/** The hosted build uses the same shell-first .env fallback as the Alchemy deployment. */
export const buildHostedDocs = Effect.fn("buildHostedDocs")(function* (
  root: string,
  generated: ReadonlyArray<ReferencePage> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filename = path.resolve(root, "../hosted/.env");
  /** The managed demo, unless the operator names another viewer that serves the sample plan. */
  const build = Config.String("VITE_DEMO_ORIGIN").pipe(
    Config.withDefault("https://prdtrace.com"),
    Effect.flatMap((origin) => buildDocs(root, origin, generated)),
  );
  if (!(yield* fs.exists(filename))) return yield* build;
  const environment = yield* ConfigProvider.ConfigProvider;
  const dotEnv = yield* ConfigProvider.fromDotEnv({ path: filename });
  return yield* build.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.orElse(environment, dotEnv))),
  );
});
if (import.meta.main)
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* path.fromFileUrl(new URL("../", import.meta.url));
    const generated = [yield* apiPage];
    if (Array.contains(process.argv, "--development")) {
      const { loadEnv } = yield* Effect.promise(() => import("vite"));
      const env = loadEnv("development", root, "VITE_");
      return yield* buildDocs(root, env.VITE_DEMO_ORIGIN, generated);
    }
    return yield* Array.contains(process.argv, "--hosted")
      ? buildHostedDocs(root, generated)
      : buildDocs(root, "", generated);
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
