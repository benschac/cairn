import { expect, it } from "@effect/vitest";
import { Array, Predicate, Schema, Struct } from "effect";

import repoManifest from "../../../.cairn/manifest.json" with { type: "json" };
import repoSpecIndex from "../../../.cairn/spec.json" with { type: "json" };
import { Manifest, OrderedAfter, SpecIndex } from "../src/index.ts";

/** `value` as JSON on one line, its keys in the order it holds them. */
const compact = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it("this repo's manifest.json is written again with every key where it was", () => {
  const written = Schema.encodeSync(Manifest)(Schema.decodeUnknownSync(Manifest)(repoManifest));
  expect(compact(written)).toBe(compact(repoManifest));
});

it("this repo's spec.json is written again with every key where it was", () => {
  const written = Schema.encodeSync(SpecIndex)(Schema.decodeUnknownSync(SpecIndex)(repoSpecIndex));
  expect(compact(written)).toBe(compact(repoSpecIndex));
});

it.prop(
  "a task's orderedAfter is written only when it holds an ordering, and reads back the same",
  [Manifest, Schema.Array(OrderedAfter)],
  ([manifest, orderings]) => {
    const ordered = Struct.assign(manifest, {
      tasks: Array.modifyHeadNonEmpty(manifest.tasks, (task) =>
        Struct.assign(task, { orderedAfter: orderings }),
      ),
    });
    const encoded = Schema.encodeSync(Manifest)(ordered);
    expect(Predicate.hasProperty(Array.headNonEmpty(encoded.tasks), "orderedAfter")).toBe(
      Array.isReadonlyArrayNonEmpty(orderings),
    );
    expect(Schema.decodeSync(Manifest)(encoded)).toEqual(ordered);
  },
);
