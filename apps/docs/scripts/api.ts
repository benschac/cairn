// The JavaScript API page: what `docgen` writes from the JSDoc in packages/contract/src/js.ts
// (`pnpm --dir packages/contract run docgen`), reshaped into a docs page with one title.
import { Array, Effect, FileSystem, Option, Path, String } from "effect";
import type { ReferencePage } from "./reference.ts";

const FRONT_MATTER = /^---\n[\s\S]*?\n---\n/u;
// The table of contents links to heading anchors, which the docs renderer does not give headings.
const CONTENTS = /## Exports Grouped by Category\n[\s\S]*?\n---\n/u;

/** docgen's module page as a docs page: its overview under one title, each heading a level down. */
export const apiMarkdown = (title: string, generated: string): string => {
  const body = String.replace(CONTENTS, "")(String.replace(FRONT_MATTER, "")(generated));
  const lines = Array.reduce(
    String.split(body, "\n"),
    { fenced: false, lines: Array.empty<string>() },
    (state, line) => {
      const fence = String.startsWith("```")(line);
      const fenced = fence ? !state.fenced : state.fenced;
      if (state.fenced || fence) return { fenced, lines: Array.append(state.lines, line) };
      if (line === "---") return state;
      // Blank lines collapse to one outside code; inside a fence they are part of the example.
      if (line === "" && Option.contains(Array.last(state.lines), "")) return state;
      if (String.endsWith(" overview")(line) && String.startsWith("## ")(line))
        return { fenced, lines: Array.append(state.lines, "# " + title) };
      if (String.startsWith("#")(line))
        return { fenced, lines: Array.append(state.lines, "#" + line) };
      return { fenced, lines: Array.append(state.lines, line) };
    },
  ).lines;
  return String.trim(Array.join(lines, "\n")) + "\n";
};

/**
 * The page docgen generated for `@prddd/contract/js`. The docs build scripts run docgen first; a
 * build without it, such as a test's, leaves the page out and says so.
 */
export const apiPage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(
    new URL("../../../packages/contract/docs/modules/js.ts.md", import.meta.url),
  );
  if (!(yield* fs.exists(file))) {
    yield* Effect.logWarning(`${file} is missing; run pnpm --dir packages/contract run docgen`);
    return Option.none<ReferencePage>();
  }
  const generated = yield* fs.readFileString(file);
  return Option.some<ReferencePage>({
    slug: "reference/js",
    title: "@prddd/contract/js",
    markdown: apiMarkdown("@prddd/contract/js", generated),
  });
});
