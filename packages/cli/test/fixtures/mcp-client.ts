import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { Array, Effect, Path } from "effect";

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
      const errors: Error[] = [];
      class CheckedClient extends Client {
        override onerror = (error: Error) => {
          errors.push(error);
        };
      }
      const client = new CheckedClient({ name: "prd-test", version: "1" });
      yield* Effect.promise(() => client.connect(transport));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (Array.isReadonlyArrayNonEmpty(errors))
            throw new AggregateError(errors, "Invalid MCP protocol stream");
        }),
      );
      return client;
    }),
    (client) => Effect.promise(() => client.close()),
  );
