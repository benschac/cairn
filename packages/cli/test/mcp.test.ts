import { delimiter } from "node:path";
import { expect, it } from "@effect/vitest";

import {
  Array,
  Config,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Path,
  Result,
  Schedule,
  Schema,
} from "effect";
import { clientFor } from "./fixtures/mcp-client.ts";
import { tools } from "../src/mcp/tools.ts";
import { cliLeg, sandbox, withPlatform } from "./equivalence.ts";

it.effect(
  "the SDK discovers bound operations and assigns PRD IDs before the first plan",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      const fs = yield* FileSystem.FileSystem;
      const client = yield* clientFor(repo.root);
      const { tools: advertised } = yield* Effect.promise(() => client.listTools());
      expect(Array.map(advertised, (entry) => entry.name)).toEqual(
        Array.map(tools, (entry) => entry.descriptor.name),
      );
      expect(advertised).not.toContainEqual(expect.objectContaining({ name: "approve" }));
      expect(advertised).toEqual(
        Array.map(tools, ({ descriptor, effects, command }) =>
          expect.objectContaining({
            name: descriptor.name,
            inputSchema: descriptor.inputSchema,
            outputSchema: descriptor.outputSchema,
            annotations: expect.objectContaining({ destructiveHint: false }),
            _meta: { "prddd/effects": effects, "prddd/command": command },
          }),
        ),
      );
      const call = (name: string, args: Record<string, unknown>) =>
        Effect.promise(() => client.callTool({ name, arguments: args }));
      const premature = yield* call("status", { task: null });
      expect(premature).toMatchObject({
        isError: true,
        structuredContent: { code: "not-initialized" },
      });
      const created = yield* call("init", { agentFiles: false });
      expect(created.structuredContent).toMatchObject({
        created: expect.arrayContaining([".cairn/prd.md"]),
      });
      const prd = `${repo.root}/.cairn/prd.md`;
      yield* fs.writeFileString(prd, "# Bookshop\n");
      const assigned = yield* call("ids", { check: false });
      expect(assigned.structuredContent).toEqual({
        added: [{ id: "prd.bookshop", file: ".cairn/prd.md", line: 1 }],
        missing: 0,
      });
      expect(assigned.content).toEqual([{ type: "text", text: "IDs added: 1, missing: 0." }]);
      const assignedPrd = yield* fs.readFileString(prd);
      expect(assignedPrd).toContain("{#prd.bookshop}");
      const events = yield* fs.readFileString(`${repo.root}/.cairn/events.jsonl`);
      expect(events).toBe("");
    }).pipe(withPlatform),
  30_000,
);

it.effect(
  "CLI and MCP preserve the same files and expose the same errors",
  () =>
    Effect.gen(function* () {
      const local = yield* sandbox;
      const remote = yield* sandbox;
      const client = yield* clientFor(remote.root);
      const runCli = (args: ReadonlyArray<string>) =>
        cliLeg(args).pipe(Effect.provide(local.checkout));
      const call = (name: string, args: Record<string, unknown>) =>
        Effect.promise(() => client.callTool({ name, arguments: args }));
      const fs = yield* FileSystem.FileSystem;
      const compare = Effect.gen(function* () {
        const [left, right] = yield* Effect.all([local.snapshot, remote.snapshot]);
        expect(right).toEqual(left);
      });
      yield* runCli(["init", "--no-agent-files"]);
      yield* call("init", { agentFiles: false });
      yield* compare;
      const duplicate = yield* Effect.flip(runCli(["init", "--no-agent-files"]));
      const repeat = yield* call("init", { agentFiles: false });
      expect(duplicate).toMatchObject({ code: "already-initialized" });
      expect(repeat.structuredContent).toMatchObject({ code: "already-initialized" });
      const prd = "# Store\n";
      const spec = "# Store {#spec.store}\n\n- Implements: `prd.store`\n";
      const path = yield* Path.Path;
      const manifest = yield* path.fromFileUrl(
        new URL("./fixtures/agent-access/manifest.json", import.meta.url),
      );
      yield* Effect.forEach([local, remote], ({ root }) =>
        Effect.all([
          fs.writeFileString(path.join(root, ".cairn/prd.md"), prd),
          fs.writeFileString(path.join(root, ".cairn/spec.md"), spec),
          fs.copyFile(manifest, path.join(root, ".cairn/manifest.json")),
        ]),
      );
      yield* Effect.flip(runCli(["ids", "--check"]));
      const check = yield* call("ids", { check: true });
      expect(check.structuredContent).toMatchObject({ missing: 1 });
      const original = yield* fs.readFileString(path.join(remote.root, ".cairn/prd.md"));
      expect(original).toBe(prd);
      yield* compare;
      yield* runCli(["ids"]);
      yield* call("ids", { check: false });
      yield* compare;
      const assigned = yield* fs.readFileString(path.join(remote.root, ".cairn/prd.md"));
      expect(assigned).toBe("# Store {#prd.store}\n");
      const lint = yield* call("lint", {});
      const cliLint = yield* Effect.result(runCli(["lint"]));
      const report = yield* Schema.decodeUnknownEffect(Schema.Struct({ errors: Schema.Int }))(
        lint.structuredContent,
      );
      expect(report.errors > 0).toBe(Result.isFailure(cliLint));
      expect(lint.content).toEqual([
        { type: "text", text: expect.stringContaining(`Lint found ${report.errors} errors`) },
      ]);
      yield* runCli(["status", "--json"]);
      const status = yield* call("status", { task: null });
      expect(status.structuredContent).toMatchObject({ trace: { tasks: [{ id: "t1" }] } });
      expect(status.content).toEqual([
        { type: "text", text: expect.stringMatching(/^Tasks: 1, pending human gates: [0-9]+\./u) },
      ]);
      const unknown = yield* Effect.flip(runCli(["status", "unknown"]));
      const refused = yield* call("status", { task: "unknown" });
      expect(unknown).toMatchObject({ code: "unknown-task" });
      expect(refused.structuredContent).toMatchObject({ code: "unknown-task" });
      yield* compare;
    }).pipe(withPlatform),
  30_000,
);

const planInput = {
  part: [],
  provider: null,
  source: "cli",
  model: null,
  respec: false,
  stopAfter: null,
  dryRun: false,
};
const reviewedPrd =
  "# Capture {#prd.capture}\n\nKeep a note.\n\nDone when:\n\n- Draft: Reloading keeps the note. {#prd.capture#v1}\n";

it.effect(
  "the SDK relays all three planning reviews and writes only the accepted stack",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const bin = yield* path.fromFileUrl(new URL("./fixtures/stub-claude", import.meta.url));
      const searchPath = yield* Config.String("PATH");
      const client = yield* clientFor(repo.root, {
        PATH: `${bin}${delimiter}${searchPath}`,
      });
      const call = (name: string, args: Record<string, unknown>) =>
        Effect.promise(() => client.callTool({ name, arguments: args }));
      yield* call("init", { agentFiles: false });
      yield* fs.writeFileString(path.join(repo.root, ".cairn", "prd.md"), reviewedPrd);
      const decision = Effect.fn("mcpTest.decision")(function* (
        name: string,
        args: Record<string, unknown>,
        checkpoint: string,
      ) {
        const response = yield* call(name, args);
        if (response.isError === true) {
          const error = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ message: Schema.String, hint: Schema.String }),
          )(response.structuredContent);
          return yield* Effect.die(error.message + " " + error.hint);
        }
        const result = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            kind: Schema.Literal("needs-decision"),
            checkpoint: Schema.String,
            decision: Schema.String,
            continueWith: Schema.String,
          }),
        )(response.structuredContent);
        // A summary that carries what the agent needs to go on, not the whole review again.
        expect(response.content).toEqual([
          {
            type: "text",
            text: `Decision ${result.decision} waits at the ${result.checkpoint} checkpoint. ${result.continueWith}`,
          },
        ]);
        expect(result.checkpoint).toBe(checkpoint);
        return result.decision;
      });
      const statements = yield* decision("plan", planInput, "statements");
      const spec = yield* decision(
        "plan_continue",
        { decision: statements, answer: null, answers: { "prd.capture#v1": "accept" } },
        "spec",
      );
      const tasks = yield* decision(
        "plan_continue",
        { decision: spec, answer: "yes", answers: {} },
        "tasks",
      );
      const manifest = path.join(repo.root, ".cairn", "manifest.json");
      const exists = yield* fs.exists(manifest);
      expect(exists).toBe(false);
      const accepted = yield* call("plan_continue", {
        decision: tasks,
        answer: "yes",
        answers: {},
      });
      expect(accepted.structuredContent).toMatchObject({ kind: "done" });
      const saved = yield* fs.readFileString(manifest);
      expect(saved).toContain("Keep a note");
      const lint = yield* call("lint", {});
      expect(lint.structuredContent).toMatchObject({ errors: 0 });
      const status = yield* call("status", { task: null });
      expect(status.structuredContent).toMatchObject({
        trace: { tasks: [{ title: "Keep a note" }] },
      });
      const events = yield* fs.readFileString(path.join(repo.root, ".cairn", "events.jsonl"));
      expect(events).toBe("");
    }).pipe(withPlatform),
  30_000,
);

const plannerPid = Schema.FiniteFromString;
const inside = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
};

Array.forEach(["cancel", "eof"] as const, (end) =>
  it.live(
    `MCP ${end} releases the planner and reports interrupted work once`,
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const bin = yield* path.fromFileUrl(new URL("./fixtures/stub-claude", import.meta.url));
        const repo = yield* sandbox;
        const marker = path.join(repo.root, "planner.pid");
        const searchPath = yield* Config.String("PATH");
        const client = yield* clientFor(repo.root, {
          PATH: `${bin}${delimiter}${searchPath}`,
          PRD_TEST_PLANNER_PID: marker,
        });
        yield* Effect.promise(() =>
          client.callTool({ name: "init", arguments: { agentFiles: false } }),
        );
        const prd = path.join(repo.root, ".cairn/prd.md");
        yield* fs.writeFileString(
          prd,
          end === "cancel" ? reviewedPrd : "# Capture {#prd.capture}\n\nKeep a note.\n",
        );
        const name = end === "cancel" ? "plan_continue" : "plan";
        let args: Record<string, unknown> = planInput;
        if (end === "cancel") {
          const setup = yield* clientFor(repo.root, { PATH: `${bin}${delimiter}${searchPath}` });
          const review = yield* Effect.promise(() =>
            setup.callTool({ name: "plan", arguments: planInput }),
          );
          const pending = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              checkpoint: Schema.Literal("statements"),
              decision: Schema.String,
            }),
          )(review.structuredContent);
          yield* Effect.promise(() => setup.close());
          args = {
            decision: pending.decision,
            answer: null,
            answers: { "prd.capture#v1": "accept" },
          };
        }
        const progress: string[] = [];
        const pending = yield* Effect.forkScoped(
          Effect.tryPromise((signal) =>
            client.callTool({ name, arguments: args }, undefined, {
              signal,
              onprogress: (event) => {
                if (event.message !== undefined) progress.push(event.message);
              },
            }),
          ).pipe(Effect.result),
        );
        const wait = Schedule.spaced("40 millis");
        const started = yield* fs
          .exists(marker)
          .pipe(Effect.repeat({ until: Boolean, schedule: wait, times: 150 }));
        expect(started).toBe(true);
        expect(progress).toContain(
          end === "cancel" ? "Continuing after statements review" : "Starting plan",
        );
        if (end === "cancel") {
          const saved = yield* fs.readFileString(prd);
          expect(saved).toContain("Reloading keeps the note.");
          expect(saved).not.toContain("Draft:");
        }
        const text = yield* fs.readFileString(marker);
        const pid = yield* Schema.decodeEffect(plannerPid)(text);
        if (end === "cancel") yield* Fiber.interrupt(pending);
        else yield* Effect.promise(() => client.close());
        const result = yield* Fiber.await(pending);
        expect(Exit.isFailure(result) || Result.isFailure(result.value)).toBe(true);
        const stillRunning = yield* Effect.sync(() => inside(pid)).pipe(
          Effect.repeat({ until: (alive) => !alive, schedule: wait, times: 150 }),
        );
        expect(stillRunning).toBe(false);
        const next = end === "cancel" ? client : yield* clientFor(repo.root);
        const status = yield* Effect.promise(() =>
          next.callTool({ name: "status", arguments: { task: null } }),
        );
        // A first plan may be interrupted before a manifest exists. The status error still carries the interruption.
        expect(status.content).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              text: expect.stringContaining(
                end === "cancel"
                  ? "plan-continue was interrupted. Changed files: .cairn/prd.md"
                  : "plan was interrupted. Changed files: none.",
              ),
            }),
          ]),
        );
        const again = yield* Effect.promise(() =>
          next.callTool({ name: "status", arguments: { task: null } }),
        );
        expect(again.content).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ text: expect.stringContaining("was interrupted") }),
          ]),
        );
      }).pipe(withPlatform),
    30_000,
  ),
);
