import { readFileSync } from "node:fs";

import { it } from "@effect/vitest";
import { Array, Option, Predicate, String, pipe } from "effect";
import { expect } from "vitest";

import { attr, unsafeMarkupIn, render, textOf, walk } from "./markdown-render.ts";

const headingIds = (source: string) =>
  pipe(
    source,
    String.replaceAll(/^```[\s\S]*?^```/gmu, ""),
    String.matchAll(/^#{1,6}[ \t]+.*\{#([^}\s]+)\}[ \t]*$/gmu),
    Array.fromIterable,
    Array.map(Array.get(1)),
    Array.getSomes,
  );

const renderDocument = (name: "prd" | "spec") => {
  const source = readFileSync(new URL(`../../../.cairn/${name}.md`, import.meta.url), "utf8");
  return { source, elements: walk(render(source)) };
};

const expectDocumentHeadings = ({ source, elements }: ReturnType<typeof renderDocument>) => {
  const headings = Array.filter(elements, (element) =>
    Predicate.isString(attr(element, "data-section")),
  );
  const expected = headingIds(source);
  expect(Array.length(expected)).toBeGreaterThan(5);
  expect(Array.map(headings, (heading) => attr(heading, "data-section"))).toEqual(expected);
  expect(Array.map(headings, (heading) => attr(heading, "id"))).toEqual(expected);
  // A heading may say `{#` in its prose. Only the trailing section ID must be gone from its text.
  expect(
    Array.findFirst(Array.map(headings, textOf), (text) =>
      Option.isSome(String.match(/\{#[^}\s]+\}[ \t]*$/u)(text)),
    ),
  ).toEqual(Option.none());
};

it("renders the repository PRD with its heading IDs and safe markup", () => {
  const prd = renderDocument("prd");
  expectDocumentHeadings(prd);
  expect(unsafeMarkupIn(prd.elements)).toEqual(Option.none());
});

it("renders the repository spec with its heading IDs, key chips and safe markup", () => {
  const spec = renderDocument("spec");
  expectDocumentHeadings(spec);
  expect(unsafeMarkupIn(spec.elements)).toEqual(Option.none());
  expect(
    Array.countBy(spec.elements, (element) => Predicate.isNotUndefined(attr(element, "data-key"))),
  ).toBeGreaterThan(20);
});
