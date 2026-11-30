import { expect, it } from "@effect/vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Array, Effect, FileSystem, Path, Result, Schema } from "effect";
import { tools } from "../src/mcp/tools.ts";
import { cliLeg, sandbox, withPlatform } from "./equivalence.ts";

const clientFor = (root: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const executable = yield* path.fromFileUrl(new URL("../src/main.ts", import.meta.url));
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [executable, "mcp", "--repo", root],
        stderr: "inherit",
      });
      const client = new Client({ name: "prd-test", version: "1" });
      yield* Effect.promise(() => client.connect(transport));
      return client;
    }),
    (client) => Effect.promise(() => client.close()),
  );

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
            _meta: { "cairn/effects": effects, "cairn/command": command },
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
      const created = yield* call("init", {});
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
      yield* runCli(["init"]);
      yield* call("init", {});
      yield* compare;
      const duplicate = yield* Effect.flip(runCli(["init"]));
      const repeat = yield* call("init", {});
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
      yield* runCli(["status", "--json"]);
      const status = yield* call("status", { task: null });
      expect(status.structuredContent).toMatchObject({ trace: { tasks: [{ id: "t1" }] } });
      const unknown = yield* Effect.flip(runCli(["status", "unknown"]));
      const refused = yield* call("status", { task: "unknown" });
      expect(unknown).toMatchObject({ code: "unknown-task" });
      expect(refused.structuredContent).toMatchObject({ code: "unknown-task" });
      yield* compare;
    }).pipe(withPlatform),
  30_000,
);
