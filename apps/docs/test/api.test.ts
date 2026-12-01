import { expect, it } from "@effect/vitest";
import { Array } from "effect";
import { apiMarkdown } from "../scripts/api.ts";

const generated = Array.join(
  [
    "---",
    "title: js.ts",
    "nav_order: 1",
    "parent: Modules",
    "---",
    "",
    "## js.ts overview",
    "",
    "Read a workspace.",
    "",
    "---",
    "",
    "## Exports Grouped by Category",
    "",
    "- [parsing](#parsing)",
    "  - [parseConfig](#parseconfig)",
    "",
    "---",
    "",
    "# parsing",
    "",
    "## parseConfig",
    "",
    "```ts",
    "# not a heading",
    "",
    "",
    "```",
    "",
  ],
  "\n",
);

it("docgen's page becomes one titled page with its headings a level down and its code intact", () => {
  expect(apiMarkdown("@prddd/contract/js", generated)).toBe(
    Array.join(
      [
        "# @prddd/contract/js",
        "",
        "Read a workspace.",
        "",
        "## parsing",
        "",
        "### parseConfig",
        "",
        "```ts",
        "# not a heading",
        "",
        "",
        "```",
        "",
      ],
      "\n",
    ),
  );
});
