import { Session, Sha } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Option, Record, Result, Schema, String } from "effect";

import {
  diffOptionsOf,
  itemIdOf,
  itemsOf,
  marksOf,
  occurrencesOf,
  occurrencesOfPatches,
  olderItemIdOf,
  parsePatch,
  turnTargetOf,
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

const sha = (character: string) => Sha.make(String.repeat(40)(character));

const COMMITS = ["a", "b", "c"] as const;

/** Each text as a commit's patch: the commit `a`, `b`, `c` in order, with `session`. */
const patchesOf = (texts: ReadonlyArray<string>, session: string | null = null) =>
  Array.zipWith(COMMITS, texts, (commit, text) => ({ session, sha: sha(commit), text }));

const occurrencesIn = (texts: ReadonlyArray<string>, session: string | null = null) =>
  Result.getOrThrow(occurrencesOfPatches(patchesOf(texts, session)));

it("a list holds one diff item per file, with the ID diff:<path> and a starting version", () => {
  const { files } = parsed(commitPatch);
  const items = itemsOf(occurrencesOf([{ files, session: null, sha: sha("a") }]));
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
  const occurrences = occurrencesIn([commitPatch, plainPatch, commitPatch]);
  expect(Array.map(occurrences, ({ file }) => file.name)).toEqual(
    Array.flatten([COMMIT_FILES, [".cairn/manifest.json", ".cairn/spec.json"], COMMIT_FILES]),
  );
  expect(Array.map(occurrences, ({ sha: commit }) => commit)).toEqual(
    Array.flatten([
      Array.replicate(sha("a"), 3),
      Array.replicate(sha("b"), 2),
      Array.replicate(sha("c"), 3),
    ]),
  );
  expect(occurrencesOfPatches([])).toEqual(Result.succeed([]));
  expect(
    Result.isFailure(
      occurrencesOfPatches([
        { session: null, sha: sha("a"), text: commitPatch },
        { session: null, sha: sha("b"), text: Reflect.get({}, "text") },
      ]),
    ),
  ).toBe(true);
});

it("a path's newest occurrence holds diff:<path>, and each older one its commit's ID", () => {
  const occurrences = occurrencesIn([commitPatch, plainPatch, commitPatch]);
  const ids = Array.map(occurrences, ({ id }) => id);
  expect(ids).toEqual(
    Array.flatten([
      Array.map(COMMIT_FILES, (path) => olderItemIdOf(sha("a"), path)),
      ["diff:.cairn/manifest.json", "diff:.cairn/spec.json"],
      Array.map(COMMIT_FILES, itemIdOf),
    ]),
  );
  expect(Array.dedupe(ids)).toEqual(ids);
  expect(Array.map(itemsOf(occurrences), (item) => item.id)).toEqual(ids);
  expect(Array.map(occurrences, ({ isNewest }) => isNewest)).toEqual(
    Array.flatten([Array.replicate(false, 3), Array.replicate(true, 5)]),
  );
});

/** A `git show --patch` of one commit that adds the line `two <value>` to `path`. */
const showOf = (value: string, path: string) =>
  `commit ${sha(value)}
Author: a <a@example.invalid>
Date:   Sat Nov 21 21:27:03 2026 -0500

    Change ${path}

diff --git a/${path} b/${path}
index 0000000..1111111 100644
--- a/${path}
+++ b/${path}
@@ -1 +1,2 @@
 one
+two ${value}
`;

const FILE = "src/a.ts";
const SESSION = "s_writer";

/** A session whose turn `w<value>` wrote the line `two <value>` to the file. */
const writing = (values: ReadonlyArray<string>): Session =>
  Schema.decodeUnknownSync(Session)({
    format: "claude-code",
    id: SESSION,
    notes: [],
    redactions: {},
    skipped: 0,
    taskId: "t1",
    turns: Array.map(values, (value) => ({
      at: "2026-11-25T10:00:00.000Z",
      edits: [{ added: [`two ${value}`], path: FILE, removed: [] }],
      failed: false,
      id: `w${value}`,
      input: "",
      kind: "tool",
      name: "Edit",
      output: "",
      target: FILE,
    })),
    version: 1,
  });

it("every occurrence a commit of the shown session wrote is marked, and a turn finds its own", () => {
  // Two commits of one session change the same file: each turn wrote the hunk of its own commit.
  const occurrences = occurrencesIn([showOf("a", FILE), showOf("b", FILE)], SESSION);
  const marks = marksOf(occurrences, writing(["a", "b"]));
  const older = olderItemIdOf(sha("a"), FILE);
  expect(Record.keys(marks)).toEqual([older, itemIdOf(FILE)]);
  expect(
    Array.map(itemsOf(occurrences, marks), (item) =>
      Array.length(Option.getOrElse(Option.fromNullishOr(item.annotations), () => [])),
    ),
  ).toEqual([1, 1]);
  expect(Option.map(turnTargetOf(occurrences, marks, "wa"), ({ id }) => id)).toEqual(
    Option.some(older),
  );
  expect(Option.map(turnTargetOf(occurrences, marks, "wb"), ({ id }) => id)).toEqual(
    Option.some(itemIdOf(FILE)),
  );
});

it("an occurrence another session's commit wrote is not marked", () => {
  const occurrences = Result.getOrThrow(
    occurrencesOfPatches([
      { session: "s_other1", sha: sha("a"), text: showOf("a", FILE) },
      { session: SESSION, sha: sha("b"), text: showOf("b", FILE) },
    ]),
  );
  const marks = marksOf(occurrences, writing(["a", "b"]));
  expect(Record.keys(marks)).toEqual([itemIdOf(FILE)]);
  expect(turnTargetOf(occurrences, marks, "wa")).toEqual(Option.none());
  expect(Record.isEmptyRecord(marksOf(occurrencesIn([showOf("a", FILE)]), writing(["a"])))).toBe(
    true,
  );
});
