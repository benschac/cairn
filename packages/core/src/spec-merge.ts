import type { PrdSectionId, SpecSectionId } from "@cairn/contract";
import { Array, HashMap, Option, Record, String } from "effect";

import { keyEntriesOf, keyLineIndexesOf, sectionsOf } from "./sections.ts";

/** The line of a key list that holds a section's own `Implements`. */
const IMPLEMENTS = /^- Implements:/u;

interface ItemMapping {
  readonly item: PrdSectionId;
  readonly section: SpecSectionId;
}

const appendItem = (line: string, { item }: ItemMapping): string => {
  if (Array.some(keyEntriesOf([line]), ([, values]) => Array.contains(values, item))) {
    return line;
  }
  const kept = String.trimEnd(line);
  return `${kept}${String.endsWith(":")(kept) ? "" : ","} \`${item}\``;
};

/**
 * Adds the mapped items to each section's first own `Implements` line, in the order
 * the mappings arrived. These edits never move a line, so the headings parsed from
 * `spec` are valid for the whole batch.
 */
export const withItemMappings = (
  spec: string,
  mappings: ReadonlyArray<ItemMapping>,
  sections = sectionsOf(spec),
): string => {
  const groups = Array.groupBy(mappings, ({ section }): string => section);
  const updates = HashMap.fromIterable(
    Array.getSomes(
      Array.map(Record.toEntries(groups), ([id, group]) =>
        Option.gen(function* () {
          const section = yield* Array.findFirst(sections, (found) => found.id === id);
          const body = String.split(section.body, "\n");
          const at = yield* Array.findFirst(keyLineIndexesOf(body), (index) =>
            Option.exists(Array.get(body, index), (line) => IMPLEMENTS.test(line)),
          );
          const line = yield* Array.get(body, at);
          return [section.line + at, Array.reduce(group, line, appendItem)] as const;
        }),
      ),
    ),
  );
  return Array.join(
    Array.map(String.split(spec, "\n"), (line, at) =>
      Option.getOrElse(HashMap.get(updates, at), () => line),
    ),
    "\n",
  );
};

/** Adds one item to the named section's own `Implements` line, if it has one. */
export const withImplements = (spec: string, section: SpecSectionId, item: PrdSectionId): string =>
  withItemMappings(spec, [{ item, section }]);
