import { PrdSectionId, Quote, SpecSectionId, type Trace } from "@prddd/contract";
import { Anchor } from "@prddd/contract/hosted";
import { anchorStateOf } from "@prddd/core/anchors";
import { expect, it } from "@effect/vitest";
import { Array, Number, Option, Schema, String, Struct } from "effect";

import { demoTrace } from "../src/demo.ts";
import { passageOf } from "../src/links.ts";
import { indexOf, type SearchEntry, type SearchField, type SearchIndex } from "../src/search.ts";

// Core's `anchorStateOf` and the viewer's `passageOf` both decide whether a quote is still in
// its section. A thread must be shown as it was found, so they are held to one answer, on the
// demo's own documents edited in the ways an author edits them.

type Which = "prd" | "spec";

const AnySectionId = Schema.Union([PrdSectionId, SpecSectionId]);
type AnySectionId = typeof AnySectionId.Type;

const toId = Schema.decodeSync(AnySectionId);

/** A section's heading line, as a pattern. */
const headingOf = (id: string) =>
  new RegExp(`^#+ .*\\{#${String.replace(/\./gu, "\\.")(id)}\\}.*$`, "mu");

const PRD_HEADING = "### Links that no longer resolve {#prd.deep-links.missing}";

const unchanged = (markdown: string) => markdown;

const EDITS: ReadonlyArray<{
  readonly edit: (markdown: string) => string;
  readonly name: string;
  readonly of: Which;
}> = [
  { edit: unchanged, name: "prd unchanged", of: "prd" },
  {
    edit: String.replace(PRD_HEADING, `A paragraph added to another section.\n\n${PRD_HEADING}`),
    name: "prd paragraph added before a section",
    of: "prd",
  },
  { edit: String.replace(/\bthe\b/gu, "THE"), name: "prd words in capitals", of: "prd" },
  {
    edit: String.replace(/(?<=\w) (?=\w)/gu, "  "),
    name: "prd whitespace doubled",
    of: "prd",
  },
  { edit: String.replace(headingOf("prd.cli"), ""), name: "prd heading removed (cli)", of: "prd" },
  {
    edit: String.replace(headingOf("prd.deep-links.missing"), ""),
    name: "prd heading removed (deep links)",
    of: "prd",
  },
  { edit: unchanged, name: "spec unchanged", of: "spec" },
  { edit: String.replace(/\bthe\b/gu, "THE"), name: "spec words in capitals", of: "spec" },
];

const withMarkdown = (trace: Trace, of: Which, markdown: string): Trace =>
  of === "prd"
    ? Struct.evolve(trace, { prd: (prd) => Struct.evolve(prd, { markdown: () => markdown }) })
    : Struct.evolve(trace, { spec: (spec) => Struct.evolve(spec, { markdown: () => markdown }) });

/** An edit with its edited trace and that trace's index, read once: the search index keeps one trace at a time. */
const variants = Array.map(EDITS, ({ edit, name, of }) => {
  const trace = withMarkdown(demoTrace, of, edit(demoTrace[of].markdown));
  return { index: indexOf(trace), markdown: trace[of].markdown, name, of };
});
type Variant = (typeof variants)[number];

/** The unedited document's index, where the quotes are taken from. */
const originalOf = (of: Which): SearchIndex =>
  Option.getOrThrow(
    Option.map(
      Array.findFirst(
        variants,
        (variant) => variant.of === of && String.endsWith("unchanged")(variant.name),
      ),
      ({ index }) => index,
    ),
  );

/** The words of a section's prose in a document, as the viewer reads them. */
const wordsOf = (index: SearchIndex, section: AnySectionId): ReadonlyArray<string> => {
  // A section's ID is the same text whichever document's brand it carries.
  const id: string = section;
  return Array.flatMap(
    Array.filter(
      index.content,
      (entry: SearchEntry) => entry.node.kind === "section" && entry.node.id === id,
    ),
    (entry: SearchEntry) =>
      Array.flatMap(
        Array.filter(entry.fields, (field) => field.kind === "prose"),
        (field: SearchField) =>
          Array.map(Array.fromIterable(String.matchAll(/\S+/gu)(field.text)), ([word]) => word),
      ),
  );
};

const anchorOn = (of: Which, section: AnySectionId, quote: Quote) =>
  Schema.decodeSync(Anchor)({
    document: "doc_aaaaaaaaaaaa",
    on: of,
    quote,
    revision: "rev_aaaaaaaaaaaa",
    section,
  });

/** A section of the demo's document, picked by a number wrapped to how many there are. */
const sectionAt = (of: Which, which: number): AnySectionId => {
  const sections = demoTrace[of].sections;
  return Option.getOrThrow(
    Option.map(Array.get(sections, Number.remainder(which, Array.length(sections))), ({ id }) =>
      toId(id),
    ),
  );
};

/** Whether core and the viewer each find the quote in the section of an edited document. */
const bothFind = ({ index, markdown, of }: Variant, section: AnySectionId, quote: Quote) => {
  const core = anchorStateOf(
    { id: Schema.decodeSync(Anchor.fields.revision)("rev_bbbbbbbbbbbb"), markdown },
    anchorOn(of, section, quote),
  );
  return {
    core: core.state === "attached",
    of,
    viewer: Option.isSome(passageOf(index, section, quote)),
  };
};

const Window = {
  capitals: Schema.Boolean,
  skip: Schema.Int.check(Schema.isBetween({ maximum: 400, minimum: 0 })),
  take: Schema.Int.check(Schema.isBetween({ maximum: 6, minimum: 2 })),
  which: Schema.Int.check(Schema.isBetween({ maximum: 1_000, minimum: 0 })),
};

// One property per edit: core keeps the last markdown it parsed, so a run stays on one document.
Array.forEach(variants, (variant) => {
  it.prop(
    `${variant.name}: core and the viewer agree on whether a passage of the original is still in its section (spec.hosted-launch.discussion)`,
    Window,
    ({ capitals, skip, take, which }) => {
      const section = sectionAt(variant.of, which);
      const words = wordsOf(originalOf(variant.of), section);
      const picked = Array.take(
        Array.drop(words, Number.remainder(skip, Number.max(1, Array.length(words)))),
        take,
      );
      Option.match(
        Schema.decodeOption(Quote)(
          (capitals ? String.toUpperCase : unchanged)(Array.join(picked, " ")),
        ),
        {
          onNone: () => undefined,
          onSome: (quote) => {
            const answer = bothFind(variant, section, quote);
            expect(answer.core).toBe(answer.viewer);
          },
        },
      );
    },
  );

  it.prop(
    `${variant.name}: core and the viewer agree on any quote in any section, found or not (spec.hosted-launch.discussion)`,
    { quote: Quote, which: Window.which },
    ({ quote, which }) => {
      const answer = bothFind(variant, sectionAt(variant.of, which), quote);
      expect(answer.core).toBe(answer.viewer);
    },
  );
});

it("a section's own passages are found by both in some edits and lost by both in others", () => {
  const answers = Array.flatMap(variants, (variant) =>
    Array.getSomes(
      Array.map(demoTrace[variant.of].sections, ({ id }) =>
        Option.map(
          Schema.decodeOption(Quote)(
            Array.join(Array.take(wordsOf(originalOf(variant.of), toId(id)), 4), " "),
          ),
          (quote) => bothFind(variant, toId(id), quote),
        ),
      ),
    ),
  );
  Array.forEach(answers, (answer) => expect(answer.core).toBe(answer.viewer));
  // Unedited text, capitals and removed headings all occur, so agreeing is not agreeing on nothing.
  expect(Array.some(answers, (answer) => answer.core)).toBe(true);
  expect(Array.some(answers, (answer) => !answer.core)).toBe(true);
});
