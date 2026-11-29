import { Array } from "effect";
import { describe, expect, it } from "vitest";

import { declarationsOf } from "../src/declarations.ts";

const lines = (...each: ReadonlyArray<string>) => Array.join(each, "\n");

describe("declarationsOf", () => {
  it("reads the top-level declarations of a file, each once, and none that are nested", () => {
    const source = lines(
      'import { Array } from "effect";',
      "export const historyOf = (commits) => commits;",
      "const pairKey = (a, b) => a + b;",
      "export interface Score {",
      "  readonly score: number;",
      "}",
      "function inner() {",
      "const nested = 1;",
      "}",
      "export function* walk() {}",
      "export type Pair = [string, string];",
      "export default class Main {}",
      "export const enum Mode {",
      "  A,",
      "}",
      "export namespace Shapes {}",
      'declare module "m" {}',
    );
    expect(declarationsOf("src/conflicts.ts", source)).toEqual([
      "historyOf",
      "pairKey",
      "Score",
      "inner",
      "walk",
      "Pair",
      "Main",
      "Mode",
      "Shapes",
    ]);
  });

  it("reads no declaration quoted in a comment or literal, and each name a binding pattern binds", () => {
    const source = lines(
      "const doc = `",
      "export const quoted = 1",
      "`;",
      "/*",
      "export const commented = 1",
      "*/",
      "function check(x) {",
      "  if (x) /`/.test(x);",
      "}",
      "export const { read, write: put, [keys.name]: local, ...rest } = api;",
      "export const [first, , second = pick(a, b)] = list;",
    );
    expect(declarationsOf("src/io.ts", source)).toEqual([
      "doc",
      "check",
      "read",
      "put",
      "local",
      "rest",
      "first",
      "second",
    ]);
  });

  it("reads a TSX file past JSX text", () => {
    const source = lines("export const View = () => <p>use ` here</p>;", "export const next = 1;");
    expect(declarationsOf("src/view.tsx", source)).toEqual(["View", "next"]);
  });
});
