import { docLinksOf, locatedDocLinks } from "../src/doc-links.ts";
import { expect, it } from "@effect/vitest";
import { Array, Effect } from "effect";
it.effect(
  "extracts and deduplicates doc destinations outside examples and locates their source section",
  () =>
    Effect.sync(() => {
      const doc = "doc_0abcdefghijk";
      const section = "prd.goal";
      const href = `doc:${doc}#${section}`;
      const source = `# Intro {#prd.intro}\n\n[Read](${href}) and [again][d].\n\n[d]: ${href}\n\n\`\`\`md\n[x](doc:doc_abcdefghijk1)\n\`\`\`\n[bad](doc:no)\n\n## More {#prd.more}\n[again](${href})`;
      expect(docLinksOf(source)).toEqual([{ target: doc, section }]);
      expect(Array.map(locatedDocLinks(source), (row) => row.sourceSection)).toEqual([
        "prd.intro",
        "prd.more",
      ]);
    }),
);

it.effect("uses the first reference definition including nested blockquotes", () =>
  Effect.sync(() => {
    const source = "[Roadmap][x]\n\n> [x]: doc:doc_abcdefghijk1\n\n[x]: doc:doc_abcdefghijk2";
    expect(docLinksOf(source)).toEqual([{ target: "doc_abcdefghijk1", section: null }]);
  }),
);
