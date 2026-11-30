import { Array, String } from "effect";
import { describe, expect, it } from "vitest";

import { declarationsOf, shapeOf } from "../src/declarations.ts";

const lines = (...each: ReadonlyArray<string>) => Array.join(each, "\n");

describe("declarationsOf", () => {
  it("reads the top-level declarations of a file, each once, and none that are nested", () => {
    const source = lines(
      'import { Array, String } from "effect";',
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
      "declare global {",
      "  interface Window { store: unknown }",
      "}",
      "namespace Api.V1 {}",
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
      "Api",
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

describe("shapeOf", () => {
  it("resolves value and type uses and ignores selectors, bindings and shadowed names", () => {
    const source = lines(
      "type Item = string;",
      "const get = () => 1;",
      "const source = { get: 2 };",
      "function read(get: Item) { return source.get + get; }",
      "const run = () => get();",
      "type Container<Item> = { get: Item };",
      "function shadow() { const get = 3; return get; }",
    );
    expect(shapeOf("store.ts", source)).toEqual([
      { name: "Item", uses: [] },
      { name: "get", uses: [] },
      { name: "source", uses: [] },
      { name: "read", uses: ["Item", "source"] },
      { name: "run", uses: ["get"] },
      { name: "Container", uses: [] },
      { name: "shadow", uses: [] },
    ]);
  });
  it("uses the root of JSX member tags, including lowercase and nested roots", () => {
    const source = lines(
      "const icons = {}, Add = 1, set = 2, div = 3;",
      "const view = () => <div><icons.Add/><icons.set.Add/></div>;",
    );
    expect(shapeOf("store.tsx", source)).toEqual([
      { name: "icons", uses: [] },
      { name: "Add", uses: [] },
      { name: "set", uses: [] },
      { name: "div", uses: [] },
      { name: "view", uses: ["icons"] },
    ]);
  });
  it("attributes each initializer separately and reads computed keys in destructuring", () => {
    expect(shapeOf("store.ts", "const key = 'k', obj = {}, { [key]: a, b } = obj, c = a;")).toEqual(
      [
        { name: "key", uses: [] },
        { name: "obj", uses: [] },
        { name: "a", uses: ["key", "obj"] },
        { name: "b", uses: ["key", "obj"] },
        { name: "c", uses: ["a"] },
      ],
    );
  });
  it("keeps type and value references when the other namespace is shadowed", () => {
    const source = lines(
      "type X = string;",
      "const make = () => 1;",
      "function read<make>(X: X) { return make(); }",
    );
    expect(shapeOf("store.ts", source)).toEqual([
      { name: "X", uses: [] },
      { name: "make", uses: [] },
      { name: "read", uses: ["X", "make"] },
    ]);
  });
  it.each([
    ["type Error = {}; const make = () => new Error();", "make", []],
    ["const x=1; function f(){ if (true) { var x=2; } return x; }", "f", []],
    ["const x=1; function f(){ if (true) { let x=2; } return x; }", "f", ["x"]],
    ["const x=1; class C { static { let x=2; void x; } }", "C", []],
    ["const x=1; function f(k){switch(k){case 0:const x=2; break; default:void x;}}", "f", []],
    ["const x=1; function f(){switch(x){case 0:const x=2;}}", "f", ["x"]],
    ["type R=string; type A<T>=T extends Array<infer R> ? R : never;", "A", []],
    ["type R=string; type A<T>=T extends Array<infer R> ? never : R;", "A", ["R"]],
    ["type Foo=string; type X=import('./other').Foo;", "X", []],
    ["const key=1; type X={ [key:string]:number };", "X", []],
    ["const meta=1; const url=import.meta.url;", "url", []],
    ["const aliased = 1, local = 2; namespace N { export {local as aliased}; }", "N", ["local"]],
    ["const A=1; enum E { A=2, B=A }", "E", []],
    ["const A=1; enum E { B=A }", "E", ["A"]],
    ["const x=1; namespace N { export const x=2; } namespace N { export const y=x; }", "N", []],
    ["const x=1; namespace N { const x=2; } namespace N { export const y=x; }", "N", ["x"]],
    [
      "const x=1; namespace Api { export const x=2; } namespace Api.V1 { export const y=x; }",
      "Api",
      [],
    ],
    [
      "const x=1; namespace Api.V1 { export const x=2; } namespace Api.V1 { export const y=x; }",
      "Api",
      [],
    ],
    [
      "const x=1; namespace Api { const x=2; } namespace Api.V1 { export const y=x; }",
      "Api",
      ["x"],
    ],
    [
      "const x=1; namespace Api.V1 { export const x=2; } namespace Api { export const y=x; }",
      "Api",
      ["x"],
    ],
    ["function deco(){} function make(deco){ @deco class Inner {} }", "make", []],
    ["function deco(){} function make(){ @deco class Inner {} }", "make", ["deco"]],
    ["function deco(){} function make(deco){ class Inner { @deco method(){} } }", "make", []],
    ["function inject(){} class C { constructor(@inject() inject: number){} }", "C", ["inject"]],
    ["type X=string; const C=class X { value!:X };", "C", []],
    ["const seed=0; const chain=seed" + String.repeat(1200)(".next") + ";", "chain", ["seed"]],
  ] as const)("resolves local bindings for %s", (source, name, uses) => {
    expect(shapeOf("source.ts", source)).toContainEqual({ name, uses });
  });

  it("declares nothing for `declare global`, and nothing that references `global` uses it", () => {
    const source = lines(
      "declare global {",
      "  interface Window { store: unknown }",
      "}",
      "export const store = 1;",
      "export const root = global;",
    );
    expect(shapeOf("store.ts", source)).toEqual([
      { name: "store", uses: [] },
      { name: "root", uses: [] },
    ]);
  });
  it("declares the root of a dotted namespace, and its uses reach that root", () => {
    const source = lines(
      "namespace Api.V1 { export const make = () => 1 }",
      "export const client = Api.V1.make();",
      "export const other = 2;",
    );
    expect(shapeOf("store.ts", source)).toEqual([
      { name: "Api", uses: [] },
      { name: "client", uses: ["Api"] },
      { name: "other", uses: [] },
    ]);
  });

  it("distinguishes a fatal parse error from a valid file declaring nothing", () => {
    expect(shapeOf("store.ts", "export const =")).toBeUndefined();
    expect(shapeOf("store.ts", "export {};")).toEqual([]);
  });
});
