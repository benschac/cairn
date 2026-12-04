import { readFileSync } from "node:fs";

import { BackfillJson, EventJson, Manifest, emptyBackfill } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Record, Schema, String, pipe } from "effect";

import repoManifest from "../../../.cairn/manifest.json" with { type: "json" };
import { GitCommit, derive } from "../src/derive.ts";

const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

const manifest = Schema.decodeUnknownSync(Manifest)(repoManifest);
const events = pipe(
  repo(".cairn/events.jsonl"),
  String.split("\n"),
  Array.filter(String.isNonEmpty),
  Array.map((line) => Schema.decodeUnknownSync(EventJson)(line)),
);
const backfill = Schema.decodeUnknownSync(BackfillJson)(repo(".cairn/backfill.json"));

/** Each backfilled sha as the base branch shows it: no trailer, reached by the base. */
const backfilled = Array.map(Record.keys(backfill.commits), (sha) =>
  Schema.decodeUnknownSync(GitCommit)({
    branch: null,
    files: [],
    onBase: true,
    parents: [],
    sections: [],
    session: null,
    sha,
    subject: "Backfilled",
    taskId: null,
  }),
);

it("this repo's events name only tasks the manifest has", () => {
  const derived = derive(manifest, [], { humanPaths: [] }, events, [], emptyBackfill);
  expect(Array.filter(derived.warnings, ({ kind }) => kind === "unknown-task")).toStrictEqual([]);
});

// A task built before its commits carried trailers lands from the commit the backfill names for it,
// once the base branch reaches it. A task built since lands from its Cairn-Task trailer on main.
it("every task the backfill names is in the manifest and lands from its commits on the base branch", () => {
  const derived = derive(manifest, [], { humanPaths: [] }, events, backfilled, backfill);
  const named = Array.dedupe(Record.values(backfill.commits));
  const statusOf = (tasks: ReadonlyArray<{ readonly id: string; readonly status: string }>) =>
    Array.map(
      Array.filter(tasks, ({ id }) => Array.contains(named, id)),
      ({ id, status }) => ({ id, status }),
    );
  expect(Array.isReadonlyArrayNonEmpty(named)).toBe(true);
  expect(Array.length(statusOf(derived.tasks))).toBe(Array.length(named));
  expect(statusOf(derived.tasks)).toStrictEqual(
    Array.map(statusOf(derived.tasks), ({ id }) => ({ id, status: "landed" })),
  );
  expect(Array.filter(derived.warnings, ({ kind }) => kind === "unknown-task")).toStrictEqual([]);
});
