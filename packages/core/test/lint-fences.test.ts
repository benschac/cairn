import { readFileSync } from "node:fs";

import { expect, it } from "@effect/vitest";
import { Array, Option, Schema, String } from "effect";

import { lint } from "../src/lint.ts";
import { assignSectionIds } from "../src/section-ids.ts";
import type { Finding, LintFile } from "../src/lint.ts";

const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const NO_GATES = { humanPaths: [] };
const PRD = "# Product {#prd.product}\n";
const SPEC = "# Spec {#spec.spec}\n\n- Context: `prd.product`\n";

const unclosedOf = (findings: ReadonlyArray<Finding>) =>
  Array.filter(findings, (finding) => finding.rule === "unclosed-fence");

/** The `unclosed-fence` findings of `text` as `prd.md` or as `spec.md`, the other file being sound. */
const lintAs = (file: LintFile, text: string) =>
  unclosedOf(
    file === "spec.md"
      ? lint(PRD, text, Option.none(), NO_GATES)
      : lint(text, SPEC, Option.none(), NO_GATES),
  );

const placeOf = (finding: Finding) => [finding.file, finding.line, finding.severity];

/** Pieces of a document whose fences all close, of three or four characters. */
const segment = {
  backtick: "```ts\nconst a = 1;\n```",
  heading: "## A heading",
  mermaid: "```mermaid\nflowchart TD\n  a --> b\n```",
  nested: "````md\n```js\nlet b;\n```\n````",
  prose: "Some prose.",
  tilde: "~~~\nplain text\n~~~",
  tildeNested: "~~~md\n```js\nlet b;\n```\n~~~",
} as const;

const Segments = Schema.Array(
  Schema.Literals(["backtick", "heading", "mermaid", "nested", "prose", "tilde", "tildeNested"]),
).check(Schema.isMaxLength(8));

/** Opening fences longer than any in `segment`, so that no line of a segment closes one. */
const Opener = Schema.Literals(["``````", "``````ts", "~~~~~~", "~~~~~~text", "  ``````js"]);

const textOf = (names: typeof Segments.Type) => Array.map(names, (name) => segment[name]);

it.prop(
  "a document whose fences all close has no unclosed-fence finding, and one more opener is one error at its line",
  {
    at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    inSpec: Schema.Boolean,
    opener: Opener,
    segments: Segments,
  },
  ({ at, inSpec, opener, segments }) => {
    const file: LintFile = inSpec ? "spec.md" : "prd.md";
    const head = inSpec ? SPEC : PRD;
    const [before, after] = Array.splitAt(textOf(segments), at % (Array.length(segments) + 1));
    const closed = `${head}${Array.join(Array.appendAll(before, after), "\n")}`;
    expect(lintAs(file, closed)).toEqual([]);

    const above = `${head}${Array.join(Array.append(before, opener), "\n")}`;
    const open = Array.join(Array.prepend(after, above), "\n");
    const found = lintAs(file, open);
    expect(Array.map(found, placeOf)).toEqual([
      [file, Option.some(Array.length(String.split(above, "\n"))), "error"],
    ]);
    expect(
      Array.every(
        found,
        ({ message }) =>
          String.includes("never closed")(message) &&
          String.includes("no section ID")(message) &&
          String.includes("longer outer fence")(message) &&
          String.includes("~~~")(message),
      ),
    ).toBe(true);
  },
);

it.prop(
  "bare fence lines of one length pair off, so an odd count leaves the last one open",
  { count: Schema.Int.check(Schema.isBetween({ maximum: 9, minimum: 0 })) },
  ({ count }) => {
    // `Array.range` is never empty, so `take` drops its one pair when `count` is 0.
    const lines = Array.flatMap(Array.range(1, count), (number) => [`Line ${number}.`, "```"]);
    const spec = `${SPEC}${Array.join(Array.take(lines, count * 2), "\n")}`;
    const last = Array.length(String.split(spec, "\n"));
    expect(Array.map(lintAs("spec.md", spec), placeOf)).toEqual(
      count % 2 === 1 ? [["spec.md", Option.some(last), "error"]] : [],
    );
  },
);

/** A `md` block that holds a `js` block, with fences of one length: the review's case. */
const NESTED = Array.join(
  [
    "```md", // 1: opens
    "```js", // 2: code, as it has an info string
    "const a = 1;", // 3
    "```", // 4: closes the fence line 1 opened
    "```", // 5: opens a fence that nothing closes
    "",
    "## After {#spec.after}", // 7: code, so not a section
    "",
  ],
  "\n",
);

it("a block nested in fences of the same length reports its second bare fence as the opener", () => {
  const lines = Array.length(String.split(SPEC, "\n")) - 1;
  const spec = `${SPEC}${NESTED}`;
  expect(Array.map(lintAs("spec.md", spec), placeOf)).toEqual([
    ["spec.md", Option.some(lines + 5), "error"],
  ]);
  expect(Array.map(lintAs("prd.md", `${PRD}${NESTED}`), placeOf)).toEqual([
    ["prd.md", Option.some(Array.length(String.split(PRD, "\n")) - 1 + 5), "error"],
  ]);
  // What the finding is for: the heading after the fence is given no ID and no other rule says so.
  const bare = `${SPEC}${String.replace(" {#spec.after}", "")(NESTED)}`;
  expect(assignSectionIds(bare, "spec").added).toEqual([]);
  expect(Array.map(lint(PRD, bare, Option.none(), NO_GATES), (finding) => finding.rule)).toEqual([
    "unclosed-fence",
  ]);
  // The two repairs the message names.
  const longer = Array.join(["````md", "```js", "const a = 1;", "```", "````", ""], "\n");
  const tilde = Array.join(["~~~md", "```js", "const a = 1;", "```", "~~~", ""], "\n");
  expect(lintAs("spec.md", `${SPEC}${longer}`)).toEqual([]);
  expect(lintAs("spec.md", `${SPEC}${tilde}`)).toEqual([]);
});

it("a line that starts with a code span of three backticks or more opens no fence", () => {
  const spans = ["```abc``` is a code span.", "```` ```md ```` blocks nest in a longer fence."];
  expect(
    Array.map(spans, (span) => {
      const spec = `${SPEC}\n${span}\n\n## After\n`;
      return [lintAs("spec.md", spec), assignSectionIds(spec, "spec").added];
    }),
  ).toEqual(Array.map(spans, () => [[], ["spec.after"]]));
});

const Marker = Schema.Literals(["-", "*", "+", "1.", "12)", "- 1."]);
const Delimiter = Schema.Literals(["```", "~~~", "````"]);

it.prop(
  "a fence on the line of a list item's marker closes at its closer, and without one is an error at the marker's line",
  { delimiter: Delimiter, language: Schema.Literals(["", "js"]), marker: Marker },
  ({ delimiter, language, marker }) => {
    const indent = String.repeat(String.length(marker) + 1)(" ");
    const opened = `${SPEC}\n${marker} ${delimiter}${language}\n${indent}const a = 1;\n`;
    const line = Array.length(String.split(SPEC, "\n")) + 1;
    expect(lintAs("spec.md", `${opened}${indent}${delimiter}\n\n## After\n`)).toEqual([]);
    expect(Array.map(lintAs("spec.md", `${opened}\n## After\n`), placeOf)).toEqual([
      ["spec.md", Option.some(line), "error"],
    ]);
  },
);

it("this repository's plan has no unclosed-fence finding, and an opener at the end of either file is one", () => {
  const prd = repo(".cairn/prd.md");
  const spec = repo(".cairn/spec.md");
  expect(unclosedOf(lint(prd, spec, Option.none(), NO_GATES))).toEqual([]);
  expect(
    Array.map(unclosedOf(lint(`${prd}\n~~~`, `${spec}\n\`\`\``, Option.none(), NO_GATES)), placeOf),
  ).toEqual([
    ["prd.md", Option.some(Array.length(String.split(prd, "\n")) + 1), "error"],
    ["spec.md", Option.some(Array.length(String.split(spec, "\n")) + 1), "error"],
  ]);
});
