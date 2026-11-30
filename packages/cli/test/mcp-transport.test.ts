import { expect, it } from "@effect/vitest";
import { Array, Effect, FileSystem, Path, Schema, Stream } from "effect";
import { sandbox, withPlatform } from "./equivalence.ts";

import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { rawMcp } from "./fixtures/raw-mcp.ts";

Array.forEach(["eof", "SIGTERM", "SIGINT"] as const, (end) => {
  it.live(
    `a negotiated MCP connection exits zero on ${end}`,
    () =>
      Effect.gen(function* () {
        const repo = yield* sandbox;
        const { call, child, exited } = yield* rawMcp(
          repo.root,
          {},
          end === "SIGTERM" ? ["--log-level", "debug"] : [],
        );
        const result = yield* call(2, "tools/call", { name: "init", arguments: {} });
        const legacy = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            content: Schema.Tuple([
              Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
            ]),
          }),
        )(result);
        expect(legacy.content[0].text).toContain(".cairn/prd.md");
        if (end === "eof") child.stdin.end();
        else child.kill(end);
        const observed = yield* Effect.promise(() => exited);
        expect(observed).toEqual([0, null]);
      }).pipe(Effect.scoped, withPlatform),
    30_000,
  );
});

it.live(
  "an invalid MCP checkout reports its recovery hint only on stderr",
  () =>
    Effect.gen(function* () {
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const executable = yield* (yield* Path.Path).fromFileUrl(
        new URL("../src/main.ts", import.meta.url),
      );
      const child = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(
        ChildProcess.make(process.execPath, [executable, "mcp", "--repo", directory]),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect(stdout).toBe("");
      expect(stderr).toContain("Run the command in a git checkout.");
      expect(code).toBe(1);
    }).pipe(Effect.scoped, withPlatform),
  30_000,
);
