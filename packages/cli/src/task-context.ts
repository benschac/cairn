import type { Section, SpecSectionId } from "@prddd/contract";
import type { Item } from "@prddd/core/items";
import { chainOf } from "@prddd/core/rollup";
import { Array, HashSet, Option, Record } from "effect";

import { sectionsMarkdownOf } from "./refine.ts";

/** A document as `planDocuments` parsed it, with its text. */
interface Parsed {
  readonly markdown: string;
  readonly sections: ReadonlyArray<Section>;
}

/** The IDs of `sections` that are in `ids`, in document order. */
const idsIn = (sections: ReadonlyArray<Section>, ids: HashSet.HashSet<string>) =>
  Array.filter(
    Array.getSomes(Array.map(sections, (section) => Option.fromUndefinedOr(section.id))),
    (id) => HashSet.has(ids, id),
  );

/**
 * What `Planner.tasks` is sent of the PRD and the spec (`spec.planning.planner-service`), each in
 * document order:
 *
 * - of the spec, the sections in `targets`, which the call drafts tasks for, and the sections
 *   they name in `Depends on`, inherited ones included; and the sections above each of these in
 *   the heading tree, whose keys it inherits, so every section sent sits under its own parents;
 * - of the PRD, the sections the targets name in `Implements`, `Defers` and `Context`. A list
 *   item named there brings the section that holds it.
 *
 * Nothing else is sent, so the model reads in full every section a draft can depend on, and a run
 * that drafts for two sections does not pay for the other two hundred. When every section is a
 * target, as on a first plan, every section is sent. A target the spec does not have adds nothing.
 */
export const taskContextOf = (
  prd: Parsed & { readonly items: ReadonlyArray<Item> },
  spec: Parsed,
  targets: ReadonlyArray<SpecSectionId>,
) => {
  const wanted = HashSet.fromIterable<string>(targets);
  const drafting = Array.filter(spec.sections, ({ id }) =>
    Option.exists(Option.fromUndefinedOr(id), (own) => HashSet.has(wanted, own)),
  );
  const parents: Record.ReadonlyRecord<string, string> = Record.fromEntries(
    Array.getSomes(
      Array.map(spec.sections, ({ id, parent }) =>
        Option.all([Option.fromUndefinedOr(id), Option.fromUndefinedOr(parent)]),
      ),
    ),
  );
  // `chainOf` gives a section and the sections above it, and stops when duplicate IDs loop.
  const needed = HashSet.fromIterable<string>(
    Array.flatMap(
      Array.appendAll<string, string>(
        targets,
        Array.flatMap(drafting, ({ keys }) => keys.dependsOn),
      ),
      (id) => chainOf(parents, id),
    ),
  );
  const named = HashSet.fromIterable<string>(
    Array.flatMap(drafting, ({ keys }) =>
      Array.flatten([keys.implements, keys.defers, keys.context]),
    ),
  );
  const holding = HashSet.fromIterable<string>(
    Array.getSomes(
      Array.map(prd.items, ({ id, section }) =>
        Option.flatMap(
          Option.filter(Option.fromUndefinedOr(id), (own) => HashSet.has(named, own)),
          () => Option.fromUndefinedOr(section),
        ),
      ),
    ),
  );
  return {
    prd: sectionsMarkdownOf(
      prd.markdown,
      prd.sections,
    )(idsIn(prd.sections, HashSet.union(named, holding))),
    spec: sectionsMarkdownOf(spec.markdown, spec.sections)(idsIn(spec.sections, needed)),
  };
};
