import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { Effect, Path } from "effect";

export const clientFor = (root: string, env: Record<string, string> = {}) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const executable = yield* path.fromFileUrl(new URL("../../src/main.ts", import.meta.url));
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [executable, "mcp", "--repo", root],
        stderr: "inherit",
        env: { ...getDefaultEnvironment(), ...env },
      });
      const client = new Client({ name: "prd-test", version: "1" });
      yield* Effect.promise(() => client.connect(transport));
      return client;
    }),
    (client) => Effect.promise(() => client.close()),
  );
