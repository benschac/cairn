import { NodeServices } from "@effect/platform-node";
import { Array, Effect, FileSystem, Path, String } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Command } from "effect/cli";
import { briefCommand } from "../src/commands/brief.ts";
import { judgeCommand } from "../src/commands/judge.ts";
import { statsCommand } from "../src/commands/stats.ts";
import { linkCommand } from "../src/commands/link.ts";
import { noteCommand } from "../src/commands/note.ts";
import { planCommand } from "../src/commands/plan.ts";
import { initCommand } from "../src/commands/init.ts";
import { idsCommand } from "../src/commands/ids.ts";
import { lintCommand } from "../src/commands/lint.ts";
import { statusCommand } from "../src/commands/status.ts";
import { MainCheckout } from "../src/main-checkout.ts";

const cli = Command.make("prd").pipe(
  Command.withSubcommands([
    initCommand,
    idsCommand,
    lintCommand,
    statusCommand,
    briefCommand,
    planCommand,
    judgeCommand,
    statsCommand,
    linkCommand,
    noteCommand,
  ]),
);
export const cliLeg = Command.runWith(cli, { version: "test" });

export const sandbox = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* spawner.exitCode(ChildProcess.make("git", ["init", "-qb", "main", root]));
  yield* spawner.exitCode(
    ChildProcess.make("git", [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "--allow-empty",
      "-qm",
      "Initial fixture",
    ]),
  );
  const dir = path.join(root, ".cairn");
  const seed = Effect.fn("seed")(function* (
    prd: string,
    spec: string,
    withManifest: boolean = false,
  ) {
    yield* fs.makeDirectory(dir);
    yield* fs.writeFileString(path.join(dir, "prd.md"), prd);
    yield* fs.writeFileString(path.join(dir, "spec.md"), spec);
    if (withManifest) {
      const fixture = yield* path.fromFileUrl(
        new URL("./fixtures/agent-access/manifest.json", import.meta.url),
      );
      yield* fs.copyFile(fixture, path.join(dir, "manifest.json"));
    }
  });
  const snapshot = Effect.gen(function* () {
    const files = yield* fs.readDirectory(dir);
    return yield* Effect.forEach(
      Array.sort(
        Array.filter(files, (file) => !String.startsWith("cairn.db")(file)),
        String.Order,
      ),
      (file) =>
        fs.readFileString(path.join(dir, file)).pipe(Effect.map((text) => [file, text] as const)),
    );
  });
  return { root, seed, snapshot, checkout: MainCheckout.fixed(root) };
});

export const withPlatform = Effect.provide(NodeServices.layer);
