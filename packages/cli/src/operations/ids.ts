import { operations, SectionId, StatementId } from "@prddd/contract";
import type { SectionPrefix } from "@prddd/contract";
import { assignItemIds, assignSectionIds, fencedOf, linesOf } from "@prddd/core/section-ids";
import { numberStatements } from "@prddd/core/statements";
import { Array, Effect, HashMap, Schema, Struct } from "effect";
import { loadPrd, loadSpec } from "../workspace.ts";
import { writeFileAtomic } from "../write-log.ts";
import { OperationContext } from "./run.ts";
import { fileFailure } from "./io.ts";

const documents = [
  { name: "prd.md", prefix: "prd", load: loadPrd },
  { name: "spec.md", prefix: "spec", load: loadSpec },
] as const satisfies ReadonlyArray<{
  readonly name: string;
  readonly prefix: SectionPrefix;
  readonly load: typeof loadPrd;
}>;

export const idChanges = Effect.forEach(documents, ({ load, name, prefix }) =>
  load.pipe(
    Effect.map((markdown) => {
      const headings = assignSectionIds(markdown, prefix);
      const items = assignItemIds(headings.markdown);
      const statements = numberStatements(items.markdown);
      return {
        added: Array.flatten([headings.added, items.added, statements.added]),
        markdown: statements.markdown,
        name,
        unplaced: Array.map(
          items.unplaced,
          (line) => `the item at ${name}:${line}: no heading with an ID is above it`,
        ),
      };
    }),
  ),
);

const AddedId = Schema.Union([SectionId, StatementId]);

const run = Effect.fn("idsOperation")(function* ({ check }: typeof operations.ids.input.Type) {
  const changes = yield* idChanges;
  const context = yield* OperationContext;
  const unplaced = Array.flatMap(changes, (change) => change.unplaced);
  yield* Effect.forEach(unplaced, (place) => context.progress(`Cannot fill ${place}`), {
    discard: true,
  });
  const added = yield* Effect.forEach(changes, (change) =>
    Effect.gen(function* () {
      const file = `.cairn/${change.name}`;
      const lines = linesOf(change.markdown);
      const fenced = fencedOf(lines);
      const positions = HashMap.fromIterable(
        Array.flatMap(lines, (line, index) => {
          const attribute =
            fenced[index] === true ? undefined : /\{#([^}\s]+)\}\s*$/u.exec(line)?.[1];
          return attribute === undefined ? [] : [[attribute, index + 1] as const];
        }),
      );
      const entries = yield* Effect.forEach(change.added, (name) =>
        Effect.gen(function* () {
          const id = yield* Schema.decodeEffect(AddedId)(name).pipe(Effect.orDie);
          const line = yield* HashMap.get(positions, id).pipe(Effect.fromOption, Effect.orDie);
          return { file, id, line };
        }),
      );
      if (!check && Array.isReadonlyArrayNonEmpty(entries))
        yield* writeFileAtomic(file, change.markdown).pipe(Effect.mapError(fileFailure));
      return entries;
    }),
  );
  const entries = Array.flatten(added);
  const missing = Array.length(unplaced) + (check ? Array.length(entries) : 0);
  return { added: entries, missing };
});

export const idsOperation = Struct.assign(operations.ids, { run });
