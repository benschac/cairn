import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { expect } from "@effect/vitest";
import { Array, Effect, Path, Record, Schema } from "effect";

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const message = Schema.fromJsonString(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.Finite,
    result: Schema.Unknown,
  }),
);

export const rawMcp = Effect.fn("test.rawMcp")(function* (
  root: string,
  env: Record<string, string> = {},
  globalFlags: ReadonlyArray<string> = [],
  /** Variables of this process left out of the server's environment. */
  unset: ReadonlyArray<string> = [],
) {
  const path = yield* Path.Path;
  const executable = yield* path.fromFileUrl(new URL("../../src/main.ts", import.meta.url));
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      spawn(
        process.execPath,
        Array.appendAll(Array.prepend(globalFlags, executable), ["mcp", "--repo", root]),
        {
          env: Record.filter(
            { ...process.env, ...env },
            (_value, name) => !Array.contains(unset, name),
          ),
          stdio: ["pipe", "pipe", "inherit"],
        },
      ),
    ),
    (proc) =>
      Effect.sync(() => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      }),
  );
  const exited = once(child, "exit");
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const call = Effect.fn("transportTest.request")(function* (
    id: number,
    method: string,
    params: unknown,
  ) {
    child.stdin.write(encode({ jsonrpc: "2.0", id, method, params }) + "\n");
    const line = yield* Effect.promise(() => reader.next());
    if (line.done === true) return yield* Effect.die("The MCP process ended before replying");
    const response = yield* Schema.decodeEffect(message)(line.value);
    expect(response.id).toBe(id);
    return response.result;
  });
  const initialized = yield* call(1, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "legacy-client", version: "1" },
  });
  expect(initialized).toMatchObject({ protocolVersion: "2025-03-26" });
  child.stdin.write(encode({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  return { call, child, exited };
});
