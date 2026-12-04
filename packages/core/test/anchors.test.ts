import { SectionId } from "@prddd/contract";
import { Anchor, AnchorState } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Number, Option, Schema, String } from "effect";

import { anchorStateOf, firstDocumentTitle, proseOf } from "../src/anchors.ts";

const FIRST = Schema.decodeSync(SectionId)("prd.alpha");
const SECOND = Schema.decodeSync(SectionId)("prd.beta");

const CURRENT = { id: Schema.decodeSync(Anchor.fields.revision)("rev_bbbbbbbbbbbb") };

const anchorOn = (section: SectionId | null, quote: string | null) =>
  Schema.decodeSync(Anchor)({
    document: "doc_aaaaaaaaaaaa",
    on: "prd",
    quote,
    revision: "rev_aaaaaaaaaaaa",
    section,
  });

const stateOf = (markdown: string, anchor: Anchor) =>
  anchorStateOf({ ...CURRENT, markdown }, anchor);

const Word = Schema.Literals(["alpha", "beta", "gamma", "delta", "kappa", "omega"]);
const Paragraph = Schema.NonEmptyArray(Word);
const Paragraphs = Schema.NonEmptyArray(Paragraph);
/** Paragraphs of words; the words need not be the generated ones, so an edit can change them. */
type Text = ReadonlyArray<ReadonlyArray<string>>;

const textOf = (paragraphs: Text) =>
  Array.join(
    Array.map(paragraphs, (words) => Array.join(words, " ")),
    "\n\n",
  );

const sectionOf = (id: string, paragraphs: Text) => `## A title {#${id}}\n\n${textOf(paragraphs)}`;

const documentOf = (...sections: ReadonlyArray<string>) => Array.join(sections, "\n\n");

/** A passage of the first section's words: `take` of them from `skip`, wrapped to the text's length. */
const passageOf = (paragraphs: Text, skip: number, take: number): string => {
  const words = Array.flatten(paragraphs);
  const from = Number.remainder(skip, Array.length(words));
  return Array.join(Array.take(Array.drop(words, from), take), " ");
};

const Shape = {
  after: Paragraphs,
  before: Paragraphs,
  first: Paragraphs,
  skip: Schema.Int.check(Schema.isBetween({ maximum: 40, minimum: 0 })),
  take: Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 })),
};

it.prop(
  "text that did not change keeps an anchor attached, whatever changed in another section (spec.hosted-launch.discussion)",
  Shape,
  ({ after, before, first, skip, take }) => {
    const quote = passageOf(first, skip, take);
    const anchor = anchorOn(FIRST, quote);
    const markdown = documentOf(sectionOf(FIRST, first), sectionOf(SECOND, after));
    expect(stateOf(markdown, anchor)).toEqual({ state: "attached" });
    expect(stateOf(documentOf(sectionOf(FIRST, first), sectionOf(SECOND, before)), anchor)).toEqual(
      { state: "attached" },
    );
    expect(stateOf(markdown, anchorOn(FIRST, null))).toEqual({ state: "attached" });
    expect(stateOf(markdown, anchorOn(null, null))).toEqual({ state: "attached" });
  },
);

it.prop(
  "a changed passage is reported as changed, never as attached (spec.hosted-launch.discussion)",
  Shape,
  ({ first, skip, take }) => {
    const quote = passageOf(first, skip, take);
    // Matching is case-sensitive and every word is lower case, so upper case matches no quote.
    const edited = Array.map(
      first,
      Array.map((word): string => String.toUpperCase(word)),
    );
    expect(
      stateOf(
        documentOf(sectionOf(FIRST, edited), sectionOf(SECOND, first)),
        anchorOn(FIRST, quote),
      ),
    ).toEqual({ original: null, reason: "passage-changed", state: "changed" });
  },
);

it.prop(
  "a removed section, or a passage that moved to another one, is changed with section-missing and never throws (spec.hosted-launch.discussion)",
  Shape,
  ({ first, skip, take }) => {
    const markdown = documentOf(sectionOf(SECOND, first));
    Array.forEach([passageOf(first, skip, take), null], (quote) =>
      expect(stateOf(markdown, anchorOn(FIRST, quote))).toEqual({
        original: null,
        reason: "section-missing",
        state: "changed",
      }),
    );
  },
);

it.prop(
  "an anchor on the current revision is attached and any other answer is a decodable state, for any markdown (spec.hosted-launch.discussion)",
  { anchor: Anchor, markdown: Schema.String },
  ({ anchor, markdown }) => {
    expect(anchorStateOf({ id: anchor.revision, markdown }, anchor)).toEqual({ state: "attached" });
    const state = anchorStateOf({ ...CURRENT, markdown }, anchor);
    expect(Schema.is(AnchorState)(state)).toBe(true);
  },
);

it("reads a section's prose the way a reader sees it", () => {
  const lines = [
    "A preamble.",
    "",
    "# Title {#prd.alpha}",
    "",
    "- Implements: `prd.other`",
    "- Files: `a.ts`",
    "",
    "Some **bold** text with a [link](https://example.com/x) and `code`.",
    "",
    "```ts",
    "const hidden = 1;",
    "```",
    "",
    "- an item with an id {#prd.alpha.item}",
    "- a plain item",
    "",
    "| head | cell |",
    "| ---- | ---- |",
    "| one  | two  |",
    "",
    "## Child {#prd.alpha.child}",
    "",
    "Only in the child.",
    "",
    "## An unidentified heading",
    "",
    "Owned by nobody.",
  ];
  const markdown = Array.join(lines, "\n");
  expect(proseOf(markdown, FIRST)).toEqual(
    Option.some(
      "Some bold text with a link and code. an item with an id a plain item head cell one two",
    ),
  );
  expect(proseOf(markdown, Schema.decodeSync(SectionId)("prd.alpha.child"))).toEqual(
    Option.some("Only in the child."),
  );
  expect(proseOf(markdown, SECOND)).toEqual(Option.none());
  // The whole document is all its prose, in order, with what no section owns.
  expect(proseOf(markdown, null)).toEqual(
    Option.some(
      "A preamble. Some bold text with a link and code. an item with an id a plain item head cell one two Only in the child. Owned by nobody.",
    ),
  );
});

it("reads done-when statements without their IDs, as the page shows them", () => {
  const markdown = Array.join(
    [
      "## Title {#prd.alpha}",
      "",
      "Done when:",
      "",
      "- The first works. {#prd.alpha#v1}",
      "- A person judges the second.",
      "",
      "  <!-- human -->",
      "",
      "  The judge reads it whole. {#prd.alpha#v2}",
      "- The third works. <!-- human --> {#prd.alpha#v3}",
    ],
    "\n",
  );
  expect(proseOf(markdown, FIRST)).toEqual(
    Option.some(
      "Done when: The first works. A person judges the second. The judge reads it whole. The third works.",
    ),
  );
  expect(stateOf(markdown, anchorOn(FIRST, "works. A person")).state).toBe("attached");
  expect(stateOf(markdown, anchorOn(FIRST, "it whole. The third")).state).toBe("attached");
  expect(stateOf(markdown, anchorOn(FIRST, "works. {#prd.alpha#v1}")).state).toBe("changed");
});

it("keeps a statement-shaped ID on an item outside a Done when list, as the page shows it", () => {
  const markdown = Array.join(
    ["## Title {#prd.alpha}", "", "- Not a statement. {#prd.alpha#v1}", "- Next item."],
    "\n",
  );
  expect(proseOf(markdown, FIRST)).toEqual(
    Option.some("Not a statement. {#prd.alpha#v1} Next item."),
  );
  expect(stateOf(markdown, anchorOn(FIRST, "statement. {#prd.alpha#v1} Next")).state).toBe(
    "attached",
  );
});

it("a whole-document anchor is found in prose that no section owns, and a section needs its heading as a section", () => {
  const markdown = "Intro paragraph.\n\n## A {#prd.alpha}\n\nBody.";
  expect(stateOf(markdown, anchorOn(null, "Intro paragraph."))).toEqual({ state: "attached" });
  expect(stateOf(markdown, anchorOn(null, "Intro"))).toEqual({ state: "attached" });
  expect(stateOf(markdown, anchorOn(FIRST, "Intro paragraph.")).state).toBe("changed");
  expect(stateOf(markdown, anchorOn(null, "Gone"))).toEqual({
    original: null,
    reason: "passage-changed",
    state: "changed",
  });
  // A Setext heading is no section to the product, so its anchor lost its section.
  expect(stateOf("A {#prd.alpha}\n-----\n\nBody.", anchorOn(FIRST, "Body."))).toEqual({
    original: null,
    reason: "section-missing",
    state: "changed",
  });
});

it("matches a quote across paragraphs and runs of whitespace, exactly and case-sensitively", () => {
  const markdown = `## T {#prd.alpha}\n\nOne   two\nthree.\n\nFour  five.`;
  const found = (quote: string) => stateOf(markdown, anchorOn(FIRST, quote)).state;
  expect(found("One two three. Four five.")).toBe("attached");
  expect(found("two three. Four")).toBe("attached");
  expect(found("one two")).toBe("changed");
  expect(found("three. four")).toBe("changed");
  expect(found("T")).toBe("changed");
  expect(found("hidden")).toBe("changed");
});

it("titles a document by its first level-one heading that shows any text", () => {
  expect(firstDocumentTitle("#\n\n# {#prd.alpha}\n\n# Roadmap\n\n# Later")).toEqual(
    Option.some("Roadmap"),
  );
  expect(firstDocumentTitle("## Roadmap\n\n#")).toEqual(Option.none());
});
