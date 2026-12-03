import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, FileSystem, Stream, String } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fileURLToPath } from "node:url";

import { ended } from "../../src/commands/watch.ts";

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

it.effect(
  "leaves quietly when a signal interrupts the session, and reports anything it died of",
  () =>
    Effect.gen(function* () {
      const signalled = yield* Effect.exit(ended(Exit.interrupt(1)));
      expect(Exit.isFailure(signalled) && Cause.hasInterruptsOnly(signalled.cause)).toBe(true);
      const broken = yield* Effect.exit(ended(Exit.die(new Error("the view broke"))));
      expect(
        Exit.isFailure(broken) &&
          Cause.hasFails(broken.cause) &&
          !Cause.hasInterrupts(broken.cause),
      ).toBe(true);
      const quit = yield* Effect.exit(ended(Exit.void));
      expect(quit).toStrictEqual(Exit.void);
    }),
);
