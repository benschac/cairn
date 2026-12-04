import { expect, it } from "@effect/vitest";
import { Array, Option, Result, String } from "effect";

import type { Attribution } from "../src/attribution.ts";
import {
  diffOptionsOf,
  filesOfPatches,
  itemIdOf,
  itemIdsOf,
  itemsOf,
  newestFilesOf,
  parsePatch,
} from "../src/diff.ts";
import { DiffStyle } from "../src/model.ts";
import commitPatch from "./fixtures/commit.patch?raw";
import plainPatch from "./fixtures/plain.patch?raw";

const parsed = (text: string) => Result.getOrThrow(parsePatch(text));

// The fixtures are this repository's own output: `git show --patch 5289657` and
// `git diff --patch 24774c3~1 24774c3`.

it("git show output parses into the commit message and one entry per file", () => {
  const patch = parsed(commitPatch);
  expect(Array.map(patch.files, (file) => file.name)).toEqual([
    "packages/contract/src/events.ts",
    "packages/contract/src/index.ts",
    "packages/contract/test/events.test.ts",
  ]);
  expect(Array.map(patch.files, (file) => file.type)).toEqual(["new", "change", "new"]);
  expect(
    Option.exists(patch.maybeMessage, (message) =>
      String.includes("Add the event schema with an actor")(message),
    ),
  ).toBe(true);
  expect(Array.every(patch.files, (file) => Array.isReadonlyArrayNonEmpty(file.hunks))).toBe(true);
});

it("git diff output parses into its files and carries no message", () => {
  const patch = parsed(plainPatch);
  expect(Array.map(patch.files, (file) => file.name)).toEqual([
    ".cairn/manifest.json",
    ".cairn/spec.json",
  ]);
  expect(Option.isNone(patch.maybeMessage)).toBe(true);
});

it("text with no patch in it has no files, and is not a failure", () => {
  expect(parsed("")).toEqual({ files: [], maybeMessage: Option.none() });
  expect(Array.isReadonlyArrayEmpty(parsed("not a patch at all\n").files)).toBe(true);
});

it("input the library cannot read becomes a failure value, not a throw", () => {
  // A caller that was handed something other than text, such as a body that did not decode.
  expect(Result.isFailure(parsePatch(Reflect.get({}, "text")))).toBe(true);
});

it.prop(
  "diffOptionsOf names the Highlights backend, both themes and the given style",
  [DiffStyle],
  ([style]) => {
    const options = diffOptionsOf(style);
    expect(options.preferredHighlighter).toBe("highlights");
    expect(options.theme).toEqual({ dark: "pierre-dark", light: "pierre-light" });
    expect(options.themeType).toBe("system");
    expect(options.diffStyle).toBe(style);
    expect(options.lineDiffType).toBe("word-alt");
    expect(options.hunkSeparators).toBe("line-info");
    expect(options.stickyHeaders).toBe(true);
  },
);

it("a list holds one diff item per file, with the ID diff:<path> and a starting version", () => {
  const { files } = parsed(commitPatch);
  const items = itemsOf(files);
  expect(Array.map(items, (item) => item.id)).toEqual(
    Array.map(files, (file) => `diff:${file.name}`),
  );
  expect(Array.every(items, (item) => item.type === "diff" && item.version === 0)).toBe(true);
  expect(itemIdOf("src/a.ts")).toBe("diff:src/a.ts");
});

// A WHOLE TASK: SEVERAL COMMITS' PATCHES

const COMMIT_FILES = [
  "packages/contract/src/events.ts",
  "packages/contract/src/index.ts",
  "packages/contract/test/events.test.ts",
];

it("several patches' files follow one another in order, a path two of them change twice", () => {
  const files = Result.getOrThrow(filesOfPatches([commitPatch, plainPatch, commitPatch]));
  expect(Array.map(files, (file) => file.name)).toEqual(
    Array.flatten([COMMIT_FILES, [".cairn/manifest.json", ".cairn/spec.json"], COMMIT_FILES]),
  );
  expect(filesOfPatches([])).toEqual(Result.succeed([]));
  expect(Result.isFailure(filesOfPatches([commitPatch, Reflect.get({}, "text")]))).toBe(true);
});

it("a path's newest occurrence holds diff:<path>, and each older one an ID of its place", () => {
  const files = Result.getOrThrow(filesOfPatches([commitPatch, plainPatch, commitPatch]));
  const ids = itemIdsOf(files);
  expect(ids).toEqual(
    Array.flatten([
      Array.map(COMMIT_FILES, (path, index) => `diff@${index}:${path}`),
      ["diff:.cairn/manifest.json", "diff:.cairn/spec.json"],
      Array.map(COMMIT_FILES, itemIdOf),
    ]),
  );
  expect(Array.dedupe(ids)).toEqual(ids);
  expect(Array.map(itemsOf(files), (item) => item.id)).toEqual(ids);
  expect(Array.map(newestFilesOf(files), (file) => file.name)).toEqual(
    Array.prepend(Array.prepend(COMMIT_FILES, ".cairn/spec.json"), ".cairn/manifest.json"),
  );
});

it("only a path's newest occurrence carries the marks of the shown commit's session", () => {
  const files = Result.getOrThrow(filesOfPatches([commitPatch, commitPatch]));
  const path = "packages/contract/src/index.ts";
  const turn = { id: "t1", name: "Edit", number: 1 };
  const attribution: Attribution = {
    hunks: [{ index: 0, path, traced: "traced", turns: [turn] }],
    turns: { t1: [{ index: 0, path }] },
  };
  const marked = Array.filter(
    Array.zip(files, itemsOf(files, Option.some(attribution))),
    ([file]) => file.name === path,
  );
  expect(Array.map(marked, ([, item]) => item.id)).toEqual([`diff@1:${path}`, itemIdOf(path)]);
  expect(
    Array.map(marked, ([, item]) =>
      Option.match(Option.fromNullishOr(item.annotations), {
        onNone: () => 0,
        onSome: Array.length,
      }),
    ),
  ).toEqual([0, 1]);
});
