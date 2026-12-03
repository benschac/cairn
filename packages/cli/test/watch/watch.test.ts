import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Stream, String } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fileURLToPath } from "node:url";

const main = fileURLToPath(new URL("../../src/main.ts", import.meta.url));

it.live(
  "refuses a stdout that is not a terminal: nothing on it, a non-zero exit, and stderr names prd status --json",
  () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      // A `.env` the runtime cannot read must not change what the refusal says.
      yield* fs.makeDirectory(`${dir}/.env`);
      // Standard output and standard input are pipes, so neither is a terminal.
      const child = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [main, "watch"], { cwd: dir }),
      );
      const [code, stdout, stderr] = yield* Effect.all(
        [
          child.exitCode,
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
        ],
        { concurrency: "unbounded" },
      );
      expect(code).not.toBe(0);
      expect(stdout).toBe("");
      expect(String.includes("\x1b")(stdout)).toBe(false);
      expect(stderr).toContain("prd status --json");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  30_000,
);
