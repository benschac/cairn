import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect, FileSystem, Path, Result, Schema, String } from "effect";
import { TestClock } from "effect/testing";

import { RunEntry, RunEntryJson, RunLog } from "../src/run-log.ts";
import type { CallEntry } from "../src/run-log.ts";

const at = Schema.decodeSync(Schema.DateTimeUtcFromString)("2026-11-28T21:00:00.000Z");

const call = (seq: number, name: string): CallEntry => ({
  attempt: 1,
  call: name,
  kind: "call",
  outcome: "ok",
  promptChars: 10,
  replyChars: 20,
  seconds: 1.5,
  seq,
  startedAt: at,
});

it.prop(
  "every RunEntry decodes from the JSON line it encodes to, and encodes to the same line again",
  [RunEntry],
  ([entry]) => {
    const line = Schema.encodeSync(RunEntryJson)(entry);
    const decoded = Schema.decodeSync(RunEntryJson)(line);
    expect(Schema.encodeSync(RunEntryJson)(decoded)).toBe(line);
    expect(decoded.kind).toBe(entry.kind);
  },
);

it.effect("an unknown number is left out of the line, never written as 0", () =>
  Effect.gen(function* () {
    const line = yield* Schema.encodeEffect(RunEntryJson)(call(1, "spec"));
    expect(line).not.toContain("costUsd");
    expect(line).not.toContain("uncached");
    expect(line).toContain('"seconds":1.5');
    const known = yield* Schema.encodeEffect(RunEntryJson)({ ...call(1, "spec"), costUsd: 0 });
    expect(known).toContain('"costUsd":0');
  }),
);

it.effect("RunLog.memory keeps the entries in order, numbers calls from 1 and writes nothing", () =>
  Effect.gen(function* () {
    const first = yield* RunLog.next;
    const second = yield* RunLog.next;
    yield* RunLog.record(call(first, "spec"));
    yield* RunLog.record(call(second, "tasks"));
    const entries = yield* RunLog.entries;
    expect(Array.map(entries, (entry) => (entry.kind === "call" ? entry.seq : 0))).toEqual([1, 2]);
  }).pipe(Effect.provide(RunLog.memory)),
);

it.effect("with no layer provided, recording does nothing and nothing fails", () =>
  Effect.gen(function* () {
    yield* RunLog.record(call(0, "spec"));
    yield* RunLog.saved(0, "spec", "prompt", "reply");
    const seq = yield* RunLog.next;
    const entries = yield* RunLog.entries;
    expect([seq, entries]).toEqual([0, []]);
  }),
);

it.effect("a step records its wall time when it ends, even when it fails", () =>
  Effect.gen(function* () {
    yield* RunLog.step("spec")(TestClock.adjust("3 seconds"));
    const failed = yield* Effect.flip(
      RunLog.step("tasks")(TestClock.adjust("2 seconds").pipe(Effect.andThen(Effect.fail("boom")))),
    );
    expect(failed).toBe("boom");
    const entries = yield* RunLog.entries;
    expect(
      Array.filterMap(entries, (entry) =>
        entry.kind === "step" ? Result.succeed([entry.step, entry.seconds]) : Result.failVoid,
      ),
    ).toEqual([
      ["spec", 3],
      ["tasks", 2],
    ]);
  }).pipe(Effect.provide(RunLog.memory)),
);

it.effect(
  "RunLog.folder writes run.jsonl lines that decode, and each call's prompt and reply files",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      const written = yield* Effect.gen(function* () {
        const log = yield* RunLog;
        const seq = yield* RunLog.next;
        yield* RunLog.record({
          argv: ["plan"],
          at,
          dryRun: true,
          kind: "start",
          part: [],
          run: log.run,
          source: "cli",
        });
        yield* RunLog.record(call(seq, "spec"));
        yield* RunLog.saved(seq, "spec", "the prompt", "the reply");
        yield* RunLog.record({ at, kind: "end", outcome: "ok", seconds: 4 });
        return log.directory;
      }).pipe(Effect.provide(RunLog.folder(root)));
      expect(path.basename(written)).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/u);
      const text = yield* fs.readFileString(path.join(written, "run.jsonl"));
      const lines = Array.filter(String.split(text, "\n"), String.isNonEmpty);
      const entries = yield* Effect.forEach(lines, (line) =>
        Schema.decodeEffect(RunEntryJson)(line),
      );
      expect(Array.map(entries, (entry) => entry.kind)).toEqual(["start", "call", "end"]);
      const ignore = yield* fs.readFileString(path.join(path.dirname(written), ".gitignore"));
      expect(ignore).toBe("*\n");
      const prompt = yield* fs.readFileString(path.join(written, "calls", "1-spec.prompt.txt"));
      const reply = yield* fs.readFileString(path.join(written, "calls", "1-spec.reply.txt"));
      expect([prompt, reply]).toEqual(["the prompt", "the reply"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "RunLog.folder makes no .cairn in a project that has none, and keeps the run in memory",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const entries = yield* Effect.gen(function* () {
        yield* RunLog.record(call(1, "spec"));
        return yield* RunLog.entries;
      }).pipe(Effect.provide(RunLog.folder(root)));
      expect(Array.length(entries)).toBe(1);
      const listing = yield* fs.readDirectory(root);
      expect(listing).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("RunLog.folder keeps the run in memory when the folder cannot be made", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    // `runs` is a file, so no folder can be made under it.
    yield* fs.makeDirectory(path.join(root, ".cairn"));
    yield* fs.writeFileString(path.join(root, ".cairn", "runs"), "in the way");
    const entries = yield* Effect.gen(function* () {
      yield* RunLog.record(call(1, "spec"));
      return yield* RunLog.entries;
    }).pipe(Effect.provide(RunLog.folder(root)));
    expect(Array.length(entries)).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("RunLog.folder writes nothing through a .cairn/runs that is a symbolic link", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const outside = yield* fs.makeTempDirectoryScoped();
    yield* fs.makeDirectory(path.join(root, ".cairn"));
    yield* fs.symlink(outside, path.join(root, ".cairn", "runs"));
    const log = yield* Effect.gen(function* () {
      yield* RunLog.record(call(1, "spec"));
      yield* RunLog.saved(1, "spec", "the prompt", "the reply");
      return yield* RunLog;
    }).pipe(Effect.provide(RunLog.folder(root)));
    const listing = yield* fs.readDirectory(outside);
    expect([log.directory, listing]).toEqual(["", []]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "RunLog.folder does not write through a .cairn/runs/.gitignore that is a symbolic link",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const outside = yield* fs.makeTempDirectoryScoped();
      const target = path.join(outside, ".gitignore");
      yield* fs.writeFileString(target, "kept\n");
      yield* fs.makeDirectory(path.join(root, ".cairn", "runs"), { recursive: true });
      yield* fs.symlink(target, path.join(root, ".cairn", "runs", ".gitignore"));
      const log = yield* RunLog.pipe(Effect.provide(RunLog.folder(root)));
      const kept = yield* fs.readFileString(target);
      expect([log.directory, kept]).toEqual(["", "kept\n"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a wait records how long the read took, answer or end of input alike", () =>
  Effect.gen(function* () {
    yield* RunLog.waited("Write it?\nSecond line")(TestClock.adjust("7 seconds"));
    yield* Effect.flip(
      RunLog.waited("Again?")(
        TestClock.adjust("2 seconds").pipe(Effect.andThen(Effect.fail("quit"))),
      ),
    );
    const entries = yield* RunLog.entries;
    expect(
      Array.filterMap(entries, (entry) =>
        entry.kind === "wait" ? Result.succeed([entry.question, entry.seconds]) : Result.failVoid,
      ),
    ).toEqual([
      ["Write it?", 7],
      ["Again?", 2],
    ]);
  }).pipe(Effect.provide(RunLog.memory)),
);
