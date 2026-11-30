import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Trace } from "@prddd/contract";
import { Array, Effect, Record, Schema, String } from "effect";

import { wantedOf, writePatches } from "./demo-patches.ts";

// Git sets GIT_DIR and friends inside a hook; the throwaway repository must not see them.
Array.forEach(
  Record.keys(Record.filter(process.env, (_, key) => String.startsWith("GIT_")(key))),
  (key) => Reflect.deleteProperty(process.env, key),
);
const repo = mkdtempSync(join(tmpdir(), "prddd-demo-patches-"));
const git = (...args: string[]) => {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${Array.join(args, " ")}: ${result.stderr}`);
  return String.trim(result.stdout);
};
const commit = (file: string, text: string, message: string) => {
  writeFileSync(join(repo, file), text);
  git("add", "-A");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
git("init", "-q", "-b", "main");
git("config", "user.name", "demo patches test");
git("config", "user.email", "demo-patches@example.invalid");
const first = commit("a.txt", "one\n", "First commit");
const second = commit("a.txt", "one\ntwo\n", "Second commit");
const unknown = String.repeat(40)("f");

const run = (output: string, wanted: Parameters<typeof writePatches>[2]) =>
  Effect.runPromise(writePatches(repo, output, wanted).pipe(Effect.provide(NodeServices.layer)));

await test("it writes one file per commit and one per range, at the routes' paths", async () => {
  const output = mkdtempSync(join(tmpdir(), "prddd-demo-patches-out-"));
  const { skipped, written } = await run(output, {
    commits: [first, second],
    ranges: [{ base: first, head: second }],
  });
  assert.deepEqual(skipped, []);
  assert.equal(Array.length(written), 3);
  const commitPatch = readFileSync(join(output, "commits", second), "utf8");
  assert.ok(String.includes("Second commit")(commitPatch), "the commit's message");
  assert.ok(String.includes("+two")(commitPatch), "the commit's change");
  assert.equal(
    readFileSync(join(output, "commits", first), "utf8"),
    git("show", "--patch", first) + "\n",
  );
  const rangePatch = readFileSync(join(output, "diffs", first, second), "utf8");
  assert.ok(String.includes("+two")(rangePatch), "the range's change");
  assert.ok(!String.includes("Second commit")(rangePatch), "a range has no message");
});

await test("a commit git does not have is skipped and named, and the rest are written", async () => {
  const output = mkdtempSync(join(tmpdir(), "prddd-demo-patches-out-"));
  const { skipped, written } = await run(output, {
    commits: [unknown, second],
    ranges: [{ base: unknown, head: second }],
  });
  assert.deepEqual(skipped, [`commits/${unknown}`, `diffs/${unknown}/${second}`]);
  assert.deepEqual(written, [`commits/${second}`]);
  assert.ok(!existsSync(join(output, "commits", unknown)));
  assert.ok(existsSync(join(output, "commits", second)));
});

await test("the demo trace wants every task's commits and one range per task with a parent", () => {
  const trace = Schema.decodeUnknownSync(Schema.fromJsonString(Trace))(
    readFileSync(new URL("../../apps/viewer/src/demo-trace.json", import.meta.url), "utf8"),
  );
  const wanted = wantedOf(trace);
  const everyCommit = Array.flatMap(trace.tasks, (task) =>
    Array.map(task.commits, ({ sha }) => sha),
  );
  assert.deepEqual(wanted.commits, Array.dedupe(everyCommit));
  assert.ok(Array.isReadonlyArrayNonEmpty(wanted.ranges));
  Array.forEach(wanted.ranges, ({ base, head }) => {
    assert.ok(Array.contains(wanted.commits, head), "a range ends at a commit the trace holds");
    assert.notEqual(base, head);
  });
  Array.forEach(trace.tasks, (task) => {
    const base = task.commits[0]?.parents[0];
    const head = task.commits[Array.length(task.commits) - 1]?.sha;
    if (base !== undefined && head !== undefined) {
      assert.ok(
        Array.some(wanted.ranges, (range) => range.base === base && range.head === head),
        `${task.id} has its range`,
      );
    }
  });
});
