import type { Section, SpecSectionId } from "@prddd/contract";
import type { Item } from "@prddd/core/items";
import { Array, HashSet, Option } from "effect";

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
 *   those name in `Depends on`, a key a section also inherits from the sections above it;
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
  const needed = HashSet.union(
    wanted,
    HashSet.fromIterable<string>(Array.flatMap(drafting, ({ keys }) => keys.dependsOn)),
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
