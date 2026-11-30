import { NodeServices } from "@effect/platform-node";
import { assert, it } from "@effect/vitest";
import { Array, Effect, FileSystem, Path } from "effect";
import { brokenPageLinks, matcherOf, searchPagesOf } from "../src/content.ts";
import { renderPage } from "../src/page.ts";

const guide = {
  slug: "getting-started",
  title: "Getting started",
  markdown:
    "# Getting started\n\nRun `prd plan` to generate the stack. [Command reference](/docs/reference/cli/plan/)",
};
const plan = {
  slug: "reference/cli/plan",
  title: "prd plan",
  markdown: "# prd plan\n\nPlan the stack.",
};

it.effect("prerenders readable guide content and accessible current navigation", () =>
  Effect.gen(function* () {
    const html = yield* renderPage(guide, [guide, plan]);
    assert.include(html, "Run <code");
    assert.include(html, "to generate the stack.");
    assert.include(html, 'aria-current="page"');
    assert.include(html, 'href="/docs/reference/cli/plan/"');
  }),
);
it("ranks the command and finds its guide through the viewer matcher", () => {
  const matches = matcherOf(searchPagesOf([guide, plan]))("prd plan");
  assert.deepStrictEqual(
    Array.map(matches, (item) => item.slug),
    [plan.slug, guide.slug],
  );
});
it("reports the source and destination of a missing route", () => {
  assert.deepStrictEqual(brokenPageLinks([guide, plan]), []);
  assert.deepStrictEqual(brokenPageLinks([guide]), [
    "getting-started: missing page /docs/reference/cli/plan/",
  ]);
});

it("keeps table cells and list paragraphs separate in the search index", () => {
  const markdown =
    "# Commands\n\n| Command | Effect |\n| --- | --- |\n| `plan` | review |\n\n- First item {#prd.first}\n- Second item";
  assert.deepStrictEqual(searchPagesOf([{ ...guide, markdown }])[0]?.blocks, [
    "Commands",
    "Command",
    "Effect",
    "plan",
    "review",
    "First item",
    "Second item",
  ]);
});

it.effect(
  "prerenders Mermaid with a text alternative and the canonical base for relative links",
  () =>
    Effect.gen(function* () {
      const page = { ...guide, markdown: "# Guide\n\n```mermaid\nflowchart LR\n A --> B\n```" };
      const html = yield* renderPage(page, [page]);
      assert.include(html, "data:image/svg+xml");
      assert.include(html, "Diagram source");
      assert.include(html, '<base href="/docs/getting-started/">');
    }),
);

it("indexes shell commands as separate fields alongside guide prose", () => {
  const page = { ...guide, markdown: "# Start\n\n```sh\nprd lint\nprd status\n```" };
  const entries = searchPagesOf([page]);
  assert.deepStrictEqual(entries[0]?.blocks, ["Start", "prd lint", "prd status"]);
  assert.deepStrictEqual(
    Array.map(matcherOf(entries)("prd status"), (entry) => entry.slug),
    [page.slug],
  );
});

it.effect("keeps the skip link on the landing route", () =>
  Effect.gen(function* () {
    const landing = yield* renderPage(guide, [guide], "", "/docs/");
    assert.include(landing, 'href="/docs/#content"');
    const canonical = yield* renderPage(guide, [guide]);
    assert.include(canonical, 'href="/docs/getting-started/#content"');
  }),
);

it.layer(NodeServices.layer)("the trace database guide", (t) => {
  t.effect("shows prd session put with its required --task flag", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = yield* path.fromFileUrl(
        new URL("../pages/17-trace-database.md", import.meta.url),
      );
      const markdown = yield* fs.readFileString(file);
      assert.include(markdown, "prd session put --task <id>");
    }),
  );
});
