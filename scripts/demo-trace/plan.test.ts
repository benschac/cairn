import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";

import {
  Backfill,
  Event,
  Manifest,
  SessionId,
  Sha,
  TaskId,
  defaultConfig,
  emptyBackfill,
} from "@prddd/contract";
import type { TaskStatus } from "@prddd/contract";
import { GitCommit, derive } from "@prddd/core/derive";
import { Array, DateTime, Option, Record, Schema, String } from "effect";

import { eventsOf, firstDifference, latest, LOG_FORMAT, parseLogged, progressOf } from "./plan.ts";
import type { Logged } from "./plan.ts";

const id = Schema.decodeSync(TaskId)("t1");
const session = Schema.decodeSync(SessionId)("s_abcdef");
const at = DateTime.makeUnsafe("2026-11-24T17:56:11.000Z");
const sha = Schema.decodeSync(Sha)(String.repeat(40)("a"));
const shaOf = (letter: string) => Schema.decodeSync(Sha)(String.repeat(40)(letter));

await test("parseLogged reads each commit's sha, parents, subject, time, files and trailers", () => {
  const [a, b, c] = [shaOf("a"), shaOf("b"), shaOf("c")];
  const output = Array.join(
    [
      `\x01${a}`,
      `${b} ${c}`,
      "Merge it",
      "2026-11-24T12:56:11-05:00",
      "-bad id,t7,t8",
      "s_abcdef",
      "",
      "a.ts",
      "b/c.ts",
      `\x01${b}`,
      "",
      "Root commit",
      "2026-11-24T12:56:11-05:00",
      "",
      "",
      "",
    ],
    "\n",
  );
  const [merge, root] = parseLogged(output);
  assert.deepEqual(merge?.parents, [b, c]);
  assert.deepEqual(merge?.files, ["a.ts", "b/c.ts"]);
  assert.equal(merge?.subject, "Merge it");
  assert.equal(merge?.taskId, "t7");
  assert.equal(merge?.session, session);
  assert.equal(DateTime.formatIso(merge?.ts ?? at), "2026-11-24T17:56:11.000Z");
  assert.deepEqual(root?.parents, []);
  assert.deepEqual(root?.files, []);
  assert.equal(root?.taskId, null);
  assert.equal(root?.session, null);
  assert.ok(String.startsWith("%x01")(LOG_FORMAT));
});

/** A commit of HEAD's ancestry, with the trailer `taskId` names, made `minutes` after `at`. */
const loggedOf = (letter: string, taskId: string | null, minutes: number): Logged => ({
  files: [],
  parents: [],
  session: null,
  sha: shaOf(letter),
  subject: `commit ${letter}`,
  taskId: Option.getOrNull(Option.map(Option.fromNullOr(taskId), Schema.decodeSync(TaskId))),
  ts: DateTime.add(at, { minutes }),
});

await test("progressOf gives a task the commits its trailer or the backfill names, oldest first, and lands it", () => {
  const tasks = Array.map(["t1", "t2", "t3", "t4"], (each) => ({
    id: Schema.decodeSync(TaskId)(each),
  }));
  // Newest first, as git log prints them. `d` names t2 by trailer, which wins over its backfill entry.
  const logged = [
    loggedOf("e", "t9", 4),
    loggedOf("d", "t2", 3),
    loggedOf("c", null, 2),
    loggedOf("b", "t1", 1),
    loggedOf("a", null, 0),
  ];
  const backfill = {
    commits: { [shaOf("a")]: "t1", [shaOf("d")]: "t3", [shaOf("f")]: "t4" },
    version: 1 as const,
  };
  const progress = progressOf(tasks, Schema.decodeSync(Backfill)(backfill), logged);
  const shas = (task: string) =>
    Array.map(
      Option.getOrElse(Record.get(progress, Schema.decodeSync(TaskId)(task)), () => ({
        commits: [],
        status: "missing",
      })).commits,
      (commit) => commit.sha,
    );
  assert.deepEqual(shas("t1"), [shaOf("a"), shaOf("b")]);
  assert.deepEqual(shas("t2"), [shaOf("d")]);
  // t3's backfilled commit carries t2's trailer; t4's backfilled sha is not in HEAD's ancestry.
  assert.deepEqual(shas("t3"), []);
  assert.deepEqual(shas("t4"), []);
  assert.deepEqual(
    Array.map(tasks, ({ id: each }) => Option.map(Record.get(progress, each), (p) => p.status)),
    [Option.some("landed"), Option.some("landed"), Option.some("pending"), Option.some("pending")],
  );
});

await test("eventsOf gives a done task running then done, and a gated one a human approval", () => {
  const done = eventsOf(
    { id, model: "sonnet", reasoning: "low" },
    "done",
    true,
    false,
    "human:ann",
    at,
  );
  assert.deepEqual(
    Array.map(done, (event) => [event.status, event.actor]),
    [
      ["running", "orchestrator"],
      ["done", "orchestrator"],
    ],
  );
  const gated = eventsOf(
    { id, model: "sonnet", reasoning: "low" },
    "landed",
    true,
    true,
    "human:ann",
    at,
  );
  assert.deepEqual(
    Array.map(gated, (event) => [event.status, event.actor]),
    [
      ["running", "orchestrator"],
      ["blocked_on_human", "orchestrator"],
      ["done", "human:ann"],
    ],
  );
  assert.deepEqual(
    Array.map(gated, (event) => [event.model, event.reasoning]),
    [
      ["sonnet", "low"],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
  assert.ok(Array.every(gated, (event) => event.ts === "2026-11-24T17:56:11.000Z"));
});

await test("eventsOf leaves the model off the running event of a task no session ran", () => {
  const [running] = eventsOf(
    { id, model: "sonnet", reasoning: "low" },
    "done",
    false,
    false,
    "human:ann",
    at,
  );
  assert.equal(running?.model, undefined);
  assert.equal(running?.reasoning, undefined);
});

await test("eventsOf gives a pending task no events, and a running one only running", () => {
  const task = { id, model: "sonnet", reasoning: "low" } as const;
  assert.deepEqual(eventsOf(task, "pending", true, false, "human:ann", at), []);
  assert.deepEqual(
    Array.map(eventsOf(task, "running", true, true, "human:ann", at), (e) => e.status),
    ["running"],
  );
  assert.deepEqual(
    Array.map(eventsOf(task, "failed", true, false, "human:ann", at), (e) => e.status),
    ["running", "failed"],
  );
  assert.deepEqual(
    Array.map(eventsOf(task, "blocked_on_human", true, true, "human:ann", at), (e) => e.status),
    ["running", "blocked_on_human"],
  );
});

await test("latest picks the newest time and falls back when there is none", () => {
  const later = DateTime.add(at, { hours: 1 });
  assert.equal(DateTime.Equivalence(latest([later, at], at), later), true);
  assert.equal(DateTime.Equivalence(latest([], at), at), true);
});

await test("firstDifference names the first line that differs, or none for equal texts", () => {
  assert.ok(Option.isNone(firstDifference("a\nb\n", "a\nb\n")));
  assert.deepEqual(
    firstDifference("a\nb\nc", "a\nx\nc"),
    Option.some('line 2: committed "b", generated "x"'),
  );
  assert.deepEqual(
    firstDifference("a", "a\nb"),
    Option.some('line 2: committed "(end of file)", generated "b"'),
  );
});

const manifest = Schema.decodeSync(Schema.fromJsonString(Manifest))(
  readFileSync(new URL("../../.cairn/manifest.json", import.meta.url), "utf8"),
);
const decodeEvents = Schema.decodeUnknownSync(Schema.Array(Event));
const statuses: ReadonlyArray<TaskStatus> = [
  "pending",
  "running",
  "blocked_on_human",
  "failed",
  "done",
  "landed",
];

await test("every status eventsOf is given survives derive, gated or not", () => {
  const template = Array.headNonEmpty(manifest.tasks);
  Array.forEach([false, true], (gated) =>
    Array.forEach(statuses, (status) => {
      // No event lands a task: a landed one lands from its commit, which the base branch reaches.
      const committed = status === "landed";
      // Only a gated task can wait on a human; the derivation reads an ungated one as done.
      if (status === "blocked_on_human" && !gated) return;
      const task = {
        ...template,
        files: [],
        humanGate: { required: gated, reasons: [] },
      };
      const events = eventsOf(task, status, true, gated, "human:ann", at);
      const commit = {
        branch: null,
        files: [],
        onBase: true,
        parents: [],
        sections: [],
        session: null,
        sha,
        subject: "build it",
        taskId: task.id,
      };
      const derived = derive(
        { ...manifest, tasks: [task] },
        [],
        defaultConfig,
        decodeEvents(events),
        committed ? [Schema.decodeSync(GitCommit)(commit)] : [],
        emptyBackfill,
      );
      const where = `${status}, gated ${gated}, committed ${committed}`;
      assert.deepEqual(
        Array.map(derived.tasks, (each) => each.status),
        [status],
        where,
      );
      assert.deepEqual(derived.warnings, [], where);
    }),
  );
});
