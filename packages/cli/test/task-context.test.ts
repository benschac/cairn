import { PrdSectionId, SpecSectionId } from "@prddd/contract";
import { sectionsOf } from "@prddd/core/sections";
import { expect, it } from "@effect/vitest";
import { Array, Schema, String } from "effect";

import { readPrd } from "../src/plan-documents.ts";
import { taskContextOf } from "../src/task-context.ts";

const PRD = `# Notes {#prd.notes}

Every note is plain text.

## Capture {#prd.capture}

Keep a note.

- Capture from the menu bar. {#prd.capture.menu}

## Share {#prd.share}

Share a note.

## Search {#prd.search}

Find a note.
`;

/** A spec of `count` sections under one heading, where each section depends on the ones `needs` gives it. */
const specOf = (count: number, needs: (index: number) => ReadonlyArray<number>) =>
  Array.join(
    Array.prepend(
      Array.makeBy(count, (index) =>
        Array.join(
          Array.flatten([
            [`## Section ${index} {#spec.s${index}}`, "", "- Implements: `prd.share`"],
            Array.match(needs(index), {
              onEmpty: () => [],
              onNonEmpty: (some) => [
                `- Depends on: ${Array.join(
                  Array.map(some, (other) => `\`spec.s${other}\``),
                  ", ",
                )}`,
              ],
            }),
            ["", `Body of section ${index}.`],
          ]),
          "\n",
        ),
      ),
      "# Notes spec {#spec.notes-spec}\n\nShared rules.",
    ),
    "\n\n",
  );

const TOP = "spec.notes-spec";
const specId = Schema.decodeSync(SpecSectionId);
const idsOf = (markdown: string) => Array.map(sectionsOf(markdown), ({ id }) => id);

const context = (spec: string, targets: ReadonlyArray<string>, prd = PRD) =>
  taskContextOf(
    { markdown: prd, ...readPrd(prd) },
    { markdown: spec, sections: sectionsOf(spec) },
    Array.map(targets, (id) => specId(id)),
  );

const Shape = Schema.Struct({
  /** For each section, the earlier sections it depends on, as offsets into the spec. */
  needs: Schema.Array(Schema.Array(Schema.Int.check(Schema.isBetween({ maximum: 7, minimum: 0 })))),
  targets: Schema.Array(Schema.Int.check(Schema.isBetween({ maximum: 7, minimum: 0 }))),
});

it.prop(
  "the spec sent is the targets and what they name in Depends on, each once, in spec order",
  [Shape],
  ([{ needs, targets }]) => {
    const count = 8;
    const needed = (index: number) =>
      Array.dedupe(
        Array.filter(
          Array.flatten(Array.take(Array.drop(needs, index), 1)),
          (other) => other !== index,
        ),
      );
    const spec = specOf(count, needed);
    const wanted = Array.dedupe(targets);
    const expected = Array.filter(
      Array.makeBy(count, (index) => index),
      (index) =>
        Array.contains(wanted, index) ||
        Array.some(wanted, (target) => Array.contains(needed(target), index)),
    );
    const sent = context(
      spec,
      Array.map(targets, (index) => `spec.s${index}`),
    );
    // The top heading is above every section, so it comes with any target.
    expect(idsOf(sent.spec)).toEqual(
      Array.isReadonlyArrayNonEmpty(wanted)
        ? Array.prepend(
            Array.map(expected, (index) => `spec.s${index}`),
            TOP,
          )
        : [],
    );
    // Each section is whole: its keys and its body.
    Array.forEach(expected, (index) => expect(sent.spec).toContain(`Body of section ${index}.`));
  },
);

it("every section as a target sends every section", () => {
  const spec = specOf(4, () => []);
  const all = Array.getSomes(
    Array.map(sectionsOf(spec), ({ id }) => Schema.decodeUnknownOption(SpecSectionId)(id)),
  );
  const sent = context(spec, all);
  expect(sent.spec).toBe(String.trimEnd(spec));
});

it("a section two levels down a dependency is not sent", () => {
  const spec = specOf(3, (index) => (index === 0 ? [] : [index - 1]));
  expect(idsOf(context(spec, ["spec.s2"]).spec)).toEqual([TOP, "spec.s1", "spec.s2"]);
});

it("a target the spec does not have adds nothing", () => {
  const spec = specOf(2, () => []);
  expect(context(spec, ["spec.missing"])).toEqual({ prd: "", spec: "" });
  expect(idsOf(context(spec, ["spec.missing", "spec.s1"]).spec)).toEqual([TOP, "spec.s1"]);
});

it("the PRD sent is the sections the targets implement, defer or name as context", () => {
  const spec = `# Notes spec {#spec.notes-spec}

## Capture {#spec.capture}

- Implements: \`prd.capture.menu\`
- Defers: \`prd.search\`

Capture.

## Share {#spec.share}

- Implements: \`prd.share\`
- Context: \`prd.notes\`

Share.
`;
  const capture = context(spec, ["spec.capture"]).prd;
  // The item named in Implements brings the section that holds it, with the section's own text.
  expect(Array.map(sectionsOf(capture), ({ id }) => id)).toEqual(
    Array.map(["prd.capture", "prd.search"], (id) => Schema.decodeSync(PrdSectionId)(id)),
  );
  expect(capture).toContain("- Capture from the menu bar. {#prd.capture.menu}");
  expect(capture).not.toContain("Share a note.");
  expect(capture).not.toContain("Every note is plain text.");
  // A section named only in Context is sent too.
  const share = context(spec, ["spec.share"]).prd;
  expect(Array.map(sectionsOf(share), ({ id }) => id)).toEqual(["prd.notes", "prd.share"]);
  expect(share).toContain("Every note is plain text.");
});

it("a target is sent with the sections above it, whose keys it inherits", () => {
  const spec = `# Notes spec {#spec.notes-spec}

## Contract {#spec.contract}

- Implements: \`prd.capture\`
- Files: \`src/schema/\`
- Depends on: \`spec.models\`

Shared rules.

### Ids {#spec.contract.ids}

- Files: \`src/ids.ts\`

Ids.

### Links {#spec.contract.links}

Links.

## Models {#spec.models}

Models.

## Other {#spec.other}

Other.
`;
  const sent = context(spec, ["spec.contract.ids"]);
  // The parent holds the Files and Depends on that the target inherits; its sibling is not sent.
  expect(idsOf(sent.spec)).toEqual([TOP, "spec.contract", "spec.contract.ids", "spec.models"]);
  expect(sent.spec).toContain("- Files: `src/schema/`");
  // The inherited Implements brings its PRD section.
  expect(Array.map(sectionsOf(sent.prd), ({ id }) => id)).toEqual(["prd.capture"]);
});

it("a dependency under another heading is sent under its own parents", () => {
  const spec = `# Notes spec {#spec.notes-spec}

## Api {#spec.api}

- Files: \`src/api.ts\`
- Depends on: \`spec.storage.adapter\`

Api.

## Storage {#spec.storage}

- Files: \`src/storage/\`

Storage.

### Adapter {#spec.storage.adapter}

Adapter.

### Cache {#spec.storage.cache}

Cache.
`;
  expect(idsOf(context(spec, ["spec.api"]).spec)).toEqual([
    TOP,
    "spec.api",
    "spec.storage",
    "spec.storage.adapter",
  ]);
});

it("a heading and its child with one ID do not loop", () => {
  const spec = `# Notes spec {#spec.notes-spec}

## Twice {#spec.twice}

Outer.

### Twice {#spec.twice}

Inner.
`;
  expect(idsOf(context(spec, ["spec.twice"]).spec)).toContain("spec.twice");
});
