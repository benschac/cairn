import type { Section, Trace, TraceSection } from "@prddd/contract";
import { Slug } from "@prddd/contract";
import { assignSectionIds } from "@prddd/core/section-ids";
import { sectionsOf } from "@prddd/core/sections";
import { Array, Option, Schema, String, pipe } from "effect";

// A hosted PRD with no plan, as the reader reads it: a Trace with the PRD and nothing else. The
// hosted build never shows the demo's plan (spec.hosted-launch.workspace-screens).

const decodeSlug = Schema.decodeUnknownOption(Slug);

/** The kebab-case name of `title`, for the address and the file name: its letters and digits, in lowercase. */
export const slugOfTitle = (title: string): string =>
  pipe(
    title,
    String.toLowerCase,
    String.replaceAll(/[^a-z0-9]+/gu, "-"),
    String.replaceAll(/^-|-$/gu, ""),
    Option.liftPredicate(String.isNonEmpty),
    Option.getOrElse(() => "prd"),
  );

/** A heading with an ID as the Trace lists it; a heading with none is not a section. */
const traceSectionOf = (section: Section): Option.Option<TraceSection> =>
  Option.map(Option.fromUndefinedOr(section.id), (id): TraceSection => ({
    human: section.human,
    id,
    keys: { context: [], defers: [], dependsOn: [], files: [], implements: [] },
    level: section.level,
    line: section.line,
    parent: Option.getOrNull(Option.fromUndefinedOr(section.parent)),
    summary: null,
    title: section.title,
  }));

/** Whether the first line with text is a level 1 heading, which is the document's title. */
const startsWithTitle = (markdown: string): boolean =>
  pipe(
    String.split(markdown, "\n"),
    Array.findFirst((line) => String.isNonEmpty(String.trim(line))),
    Option.exists(String.startsWith("# ")),
  );

/**
 * The text the reader shows. The reader draws the text under a heading, so text that comes before
 * the first heading, or a document with no heading at all, is given the title of the PRD to sit under.
 */
const titled = (title: string, markdown: string): string =>
  startsWithTitle(markdown) ? markdown : `# ${title}\n\n${markdown}`;

/**
 * The Trace of a PRD that has no plan. A heading that has no `{#id}` gets one in what is shown (the
 * stored markdown is not changed), so every section can be opened and linked. The Trace holds no
 * spec, no task and no section status, so the reader draws no status line.
 */
export const prdTraceOf = (title: string, markdown: string): Trace => {
  const shown = assignSectionIds(titled(title, markdown), "prd").markdown;
  return {
    baseBranch: "main",
    feature: Option.getOrElse(decodeSlug(slugOfTitle(title)), () => Slug.make("prd")),
    judgments: [],
    notes: [],
    prd: {
      items: [],
      markdown: shown,
      path: "prd.md",
      sections: Array.getSomes(Array.map(sectionsOf(shown), traceSectionOf)),
      statements: [],
    },
    sections: [],
    spec: { items: [], markdown: "", path: "spec.md", sections: [], statements: [] },
    tasks: [],
    version: 1,
    warnings: [],
  };
};
