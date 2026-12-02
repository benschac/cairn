import { expect, it } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { appendEvent } from "@prddd/contract/js";
import { Config, defaultConfig, TaskId } from "@prddd/contract";
import { Effect, FileSystem, Path, Schema } from "effect";
import { stats } from "../src/commands/stats.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const id = TaskId.make("t1");
const manifest = {
  version: 1,
  baseBranch: "main",
  feature: "feature",
  tasks: [
    {
      branch: "plan/01-build",
      commits: [],
      dependsOn: [],
      files: [],
      humanGate: { reasons: [], required: false },
      id,
      model: "sonnet",
      parent: null,
      prdSections: ["prd.feature"],
      reasoning: "medium",
      sessions: [],
      specSections: ["spec.feature"],
      status: "pending",
      title: "Build",
      worktree: null,
      category: "feature",
    },
  ],
};
const harness = { name: "claude-code", version: "1" };
const usage = { input: 1000, cachedInput: 0, cacheWrite: 0, output: 100, reasoning: null };

it.effect(
  "a failed checks attempt and a passing retry give two attempts and one verified task",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem,
        path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped();
      const worktree = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, ".cairn");
      yield* fs.makeDirectory(directory);
      yield* fs.writeFileString(path.join(directory, "manifest.json"), encode(manifest));
      const events = path.join(directory, "events.jsonl");
      expect(defaultConfig.verify.command).toBe("pnpm check");
      // The repo's own command: it passes once the agent has left `ok` in the worktree.
      const config = Schema.decodeUnknownSync(Config)({ verify: { command: "test -f ok" } });

      // Run `config.verify.command` in the task's worktree, as the orchestrator does when the
      // agent stops, and write the event its exit code decides.
      const attempt = Effect.fn("attempt")(function* (index: number, agentWrote: boolean) {
        const at = (minute: number) => `2026-01-01T0${index}:${minute}0:00Z`;
        appendEvent(events, {
          ts: at(0),
          taskId: id,
          status: "running",
          session: `s_attempt${index + 1}`,
          harness,
          model: "sonnet",
          modelId: "claude-sonnet-5-5",
          reasoning: "medium",
          attempt: index === 0 ? "first" : "retry",
        });
        if (agentWrote) yield* fs.writeFileString(path.join(worktree, "ok"), "");
        const process = yield* spawner.spawn(
          ChildProcess.make(config.verify.command, { cwd: worktree, shell: "/bin/sh" }),
        );
        const exit = yield* process.exitCode;
        appendEvent(
          events,
          exit === 0
            ? { ts: at(5), taskId: id, status: "done", usage, cost: 0.25, route: "api" }
            : {
                ts: at(5),
                taskId: id,
                status: "failed",
                failure: "checks",
                usage,
                cost: 0.5,
                route: "api",
              },
        );
      });
      yield* attempt(0, false);
      yield* attempt(1, true);

      const report = yield* stats({ json: true }).pipe(Effect.provide(MainCheckout.fixed(root)));
      expect(report.groups).toMatchObject([
        {
          model: "sonnet",
          metrics: {
            tasks: 1,
            verified: 1,
            costPerVerified: 0.75,
            costPerAttempt: 0.375,
            failedAttemptShare: 0.5,
            retryRate: 1,
            firstPassRate: 0,
          },
          tokens: { input: 2000, output: 200 },
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("rejects a verify command that is only whitespace", () => {
  expect(() => Schema.decodeUnknownSync(Config)({ verify: { command: "  \t " } })).toThrow(
    /verify/u,
  );
});
