import { withDocumentedDefault } from "../flag-default.ts";
import { Array, Console, Effect, Path, Runtime, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { idChanges, idsOperation } from "../operations/ids.ts";
import { runOperation } from "../operations/run.ts";
import { reportOperationError } from "../operations/cli.ts";

import { replaceFile } from "../atomic-write.ts";
import { MainCheckout } from "../main-checkout.ts";
import { CAIRN_DIRECTORY } from "../workspace.ts";

/**
 * `prd ids --check` found headings or statements without an ID or items asking for one. `added` lists the IDs
 * `prd ids` would assign; `unplaced` names the items that ask for one and have no heading with an
 * ID above them to take it from.
 */
export class MissingSectionIds extends Schema.TaggedError<
  MissingSectionIds,
  { readonly brand: unique symbol }
>()("MissingSectionIds", {
  added: Schema.Array(Schema.String),
  unplaced: Schema.Array(Schema.String),
}) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `${Array.length(this.added) + Array.length(this.unplaced)} headings, items or statements lack an ID; run prd ids`;
  }
}

/**
 * Assigns the missing section IDs in `.cairn/prd.md` (prefix `prd`) and `.cairn/spec.md` (prefix
 * `spec`), then fills each list item's empty `{#}` and gives each done-when statement without an ID one. A file is written only when IDs were added, and
 * each added ID is printed. With `check` nothing is written and the effect fails with
 * `MissingSectionIds` when any heading or statement lacks an ID or any item asks for one.
 */
export const ids = Effect.fn("ids")(function* (options: { readonly check: boolean }) {
  const results = yield* idChanges;
  const added = Array.flatMap(results, (result) => result.added);
  const unplaced = Array.flatMap(results, (result) => result.unplaced);
  yield* Effect.forEach(unplaced, (place) => Console.log(`Cannot fill ${place}`), {
    discard: true,
  });
  if (options.check) {
    yield* Effect.forEach(added, (id) => Console.log(`Missing ${id}`), { discard: true });
    yield* Effect.filterOrFail(
      Effect.succeed({ added, unplaced }),
      ({ added: missing, unplaced: stuck }) =>
        Array.isReadonlyArrayEmpty(missing) && Array.isReadonlyArrayEmpty(stuck),
      (missing) => new MissingSectionIds(missing),
    );
  } else {
    yield* write(results);
  }
});

const write = Effect.fn("ids.write")(function* (
  results: ReadonlyArray<{
    readonly added: ReadonlyArray<string>;
    readonly markdown: string;
    readonly name: string;
    readonly unplaced: ReadonlyArray<string>;
  }>,
) {
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  yield* Effect.forEach(
    Array.filter(results, (result) => Array.isReadonlyArrayNonEmpty(result.added)),
    (result) =>
      replaceFile(path.join(root, CAIRN_DIRECTORY, result.name), result.markdown).pipe(
        Effect.andThen(
          Effect.forEach(result.added, (id) => Console.log(`Added ${id}`), { discard: true }),
        ),
      ),
    { discard: true },
  );
});

export const idsCommand = Command.make(
  "ids",
  {
    check: Flag.Boolean("check").pipe(
      withDocumentedDefault(
        false,
        "Write nothing and exit 1 when a heading or statement lacks an ID or an item asks for one",
      ),
    ),
  },
  ({ check }) =>
    runOperation(idsOperation, { check }, (message) => Console.log(message)).pipe(
      Effect.flatMap(({ added, missing }) =>
        Effect.gen(function* () {
          yield* Effect.forEach(
            added,
            ({ id }) => Console.log(`${check ? "Missing" : "Added"} ${id}`),
            { discard: true },
          );
          if (check && missing > 0)
            return yield* Effect.fail({
              code: "missing-ids",
              message: `${missing} headings, items or statements lack an ID; run prd ids`,
              hint: "Run prd ids and review the assigned IDs.",
              field: null,
              changed: [],
            });
          return yield* Effect.void;
        }),
      ),
      reportOperationError,
    ),
).pipe(
  Command.withDescription(
    "Assign missing section IDs in prd.md and spec.md, fill empty {#} and number statements",
  ),
);
