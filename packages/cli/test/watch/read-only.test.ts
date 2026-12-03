import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Cause, Effect, Exit, FileSystem, Option, Path, Schema, Stream } from "effect";

import { readOnly, WriteRefused } from "../../src/watch/read-only.ts";

/** Died of `WriteRefused` and of nothing else: no failure, and no other defect. */
const isRefused = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) &&
  !Cause.hasFails(exit.cause) &&
  Array.some(
    exit.cause.reasons,
    (reason) => Cause.isDieReason(reason) && Schema.is(WriteRefused)(reason.defect),
  );

it.live("refuses every write with a defect, changes nothing, and reads as before", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = path.join(dir, "a");
    yield* fs.writeFileString(file, "kept");
    const guarded = readOnly(fs);
    const other = path.join(dir, "b");
    const writes = [
      guarded.writeFileString(file, "changed"),
      guarded.writeFile(file, new Uint8Array()),
      guarded.writeFileString(file, "more", { flag: "a" }),
      guarded.open(file, { flag: "w" }),
      guarded.open(file, { flag: "r+" }),
      guarded.remove(file),
      guarded.rename(file, other),
      guarded.copyFile(file, other),
      guarded.copy(file, other),
      guarded.link(file, other),
      guarded.symlink(file, other),
      guarded.truncate(file),
      guarded.chmod(file, 0o600),
      guarded.chown(file, 0, 0),
      guarded.utimes(file, 0, 0),
      guarded.makeDirectory(other),
      guarded.makeTempDirectory(),
      guarded.makeTempFile(),
      guarded.makeTempDirectoryScoped(),
      guarded.makeTempFileScoped(),
      Stream.run(Stream.make(new Uint8Array(1)), guarded.sink(file)),
    ];
    const exits = yield* Effect.forEach(writes, Effect.exit);
    expect(Array.map(exits, isRefused)).toStrictEqual(Array.replicate(true, Array.length(writes)));
    // Nothing moved, and reading goes through.
    const kept = yield* guarded.readFileString(file);
    const listed = yield* guarded.readDirectory(dir);
    expect(kept).toBe("kept");
    expect(listed).toStrictEqual(["a"]);
    // A handle opened for reading cannot write either.
    const handle = yield* Effect.scoped(
      Effect.gen(function* () {
        const reading = yield* guarded.open(file);
        // Reading through the handle goes through.
        const read = yield* reading.readAlloc(16);
        const info = yield* reading.stat;
        expect(Option.map(read, (bytes) => new TextDecoder().decode(bytes))).toStrictEqual(
          Option.some("kept"),
        );
        expect(info.type).toBe("File");
        return yield* Effect.all(
          [
            Effect.exit(reading.write(new Uint8Array(1))),
            Effect.exit(reading.writeAll(new Uint8Array(1))),
            Effect.exit(reading.truncate()),
          ],
          { concurrency: "unbounded" },
        );
      }),
    );
    const [wrote, wroteAll, truncated] = handle;
    expect(Array.map([wrote, wroteAll, truncated], isRefused)).toStrictEqual([true, true, true]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
