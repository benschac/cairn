import { expect, it } from "@effect/vitest";
import { Array, Schema, String } from "effect";

import { separableOf } from "../src/separable.ts";

const task = (id: string, body: string) => ({ id, bodies: [body] });
const decl = (name: string, ...uses: ReadonlyArray<string>) => ({ name, uses });
const tasks = [
  task("t1", "`left()`"),
  task("t2", "`right`"),
  task("t3", "`src/left.ts` and right"),
];

it("separates declarations sharing a helper, and ignores prose, paths and fenced code", () => {
  expect(
    separableOf([decl("left", "helper"), decl("right", "helper"), decl("helper")], tasks),
  ).toBe("split the file: t1 left; t2 right; t3 name none");
  expect(
    separableOf(
      [decl("left"), decl("right")],
      [task("t1", "left and `left.ts`"), task("t2", "~~~js\nright\n~~~")],
    ),
  ).toBe("fewer than two tasks name a declaration");
});

it("recognizes member calls and ignores literal suffixes and extensionless paths", () => {
  expect(
    separableOf(
      [decl("response"), decl("n"), decl("cli"), decl("left")],
      [
        task("t1", "`response.json()`"),
        task("t2", "`left`"),
        task("t3", "`42n` and `src/cli` and `src/[n]/page.ts`"),
      ],
    ),
  ).toBe("split the file: t1 response; t2 left; t3 name none");
});

it("recognizes indexed division and ignores bracketed route segments", () => {
  expect(
    separableOf(
      [decl("rates"), decl("i"), decl("other")],
      [task("t1", "`rates[i]/100`"), task("t2", "`other`"), task("t3", "`src/[i]/page.ts`")],
    ),
  ).toBe("split the file: t1 rates, i; t2 other; t3 name none");
});

it("follows transitive dependencies through cycles and names both owners", () => {
  expect(
    separableOf(
      [decl("left", "middle"), decl("middle", "left", "right"), decl("right"), decl("other")],
      tasks,
    ),
  ).toBe("reorder the work: t1's left depends on t2's right");
  expect(
    separableOf([decl("left"), decl("right")], Array.append(tasks, task("t4", "`left`"))),
  ).toContain("t1 and t4 both name left");
});

it.prop(
  "a single declaration or a funnel always reorders",
  [Schema.Array(Schema.String)],
  ([bodies]) => {
    const work = [{ id: "t1", bodies }];
    expect(separableOf([decl("one")], work)).toContain("reorder the work");
    expect(
      separableOf([decl("one", "a", "b", "c"), decl("a"), decl("b"), decl("c"), decl("d")], work),
    ).toContain("reorder the work");
  },
);

it.prop(
  "adding an edge preserves every reorder recommendation",
  [Schema.Array(Schema.Boolean)],
  ([edges]) => {
    const names = ["left", "right", "helper", "other"];
    const graph = Array.map(names, (name, i) =>
      decl(name, ...Array.filter(names, (_, j) => edges[i * 4 + j] === true)),
    );
    if (String.startsWith("reorder")(separableOf(graph, tasks))) {
      Array.forEach(graph, (source) => {
        Array.forEach(
          Array.filter(
            names,
            (target) => target !== source.name && !Array.contains(source.uses, target),
          ),
          (target) => {
            const next = Array.map(graph, (node) =>
              node === source ? decl(node.name, ...node.uses, target) : node,
            );
            expect(separableOf(next, tasks)).toContain("reorder the work");
          },
        );
      });
    }
  },
);
