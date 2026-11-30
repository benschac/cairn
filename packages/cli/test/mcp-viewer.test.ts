import { createConnection } from "node:net";
import { once } from "node:events";
import { rawMcp } from "./fixtures/raw-mcp.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Result, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { operations } from "@prddd/contract";
import { sandbox, withPlatform } from "./equivalence.ts";
import { clientFor } from "./fixtures/mcp-client.ts";

const StructuredError = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const started = operations["serve-start"].output;
const probe = (url: string) => HttpClient.get(new URL("/api/trace", url)).pipe(Effect.result);

const viewerClient = Effect.gen(function* () {
  const repo = yield* sandbox;
  yield* repo.seed(
    "# Store {#prd.store}",
    "# Store {#spec.store}\n\n- Implements: `prd.store`",
    true,
  );
  const client = yield* clientFor(repo.root, { PRDDD_PRESENCE_PORT: "0" });
  const call = (name: string) => Effect.promise(() => client.callTool({ name, arguments: {} }));
  const start = Effect.fn("startTestViewer")(function* () {
    const { structuredContent, isError } = yield* call("serve_start");
    if (isError === true) return yield* Effect.die(StructuredError(structuredContent));
    return yield* Schema.decodeUnknownEffect(started)(structuredContent);
  });
  return { repo, client, call, start };
});

it.live(
  "the MCP viewer owns one listening port per server and releases it on stop and EOF",
  () =>
    Effect.gen(function* () {
      const { repo, client, call, start } = yield* viewerClient;
      const first = yield* start();
      expect(first.alreadyRunning).toBe(false);
      const again = yield* start();
      expect(again).toEqual({ url: first.url, alreadyRunning: true });
      const second = yield* clientFor(repo.root, { PRDDD_PRESENCE_PORT: new URL(first.url).port });
      const busy = yield* Effect.promise(() =>
        second.callTool({ name: "serve_start", arguments: {} }),
      );
      expect(busy.structuredContent).toMatchObject({ code: "port-in-use" });
      yield* Effect.promise(() => second.close());
      const traceUrl = new URL("/api/trace", first.url);
      const response = yield* HttpClient.get(traceUrl);
      expect(response.status).toBe(200);
      const trace = yield* response.json;
      expect(trace).toMatchObject({ tasks: [{ id: "t1" }] });
      const stopped = yield* call("serve_stop");
      expect(stopped.structuredContent).toEqual({ stopped: true });
      const repeated = yield* call("serve_stop");
      expect(repeated.structuredContent).toEqual({ stopped: false });
      const closed = yield* probe(first.url);
      expect(Result.isFailure(closed)).toBe(true);
      yield* Effect.promise(() => client.close());
      const raw = yield* rawMcp(repo.root, { PRDDD_PRESENCE_PORT: "0" });
      const responseToStart = yield* raw.call(2, "tools/call", {
        name: "serve_start",
        arguments: {},
      });
      const textResult = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          content: Schema.Tuple([Schema.Struct({ text: Schema.fromJsonString(started) })]),
        }),
      )(responseToStart);
      const reopened = textResult.content[0].text;
      raw.child.stdin.end();
      const exit = yield* Effect.promise(() => raw.exited);
      expect(exit).toEqual([0, null]);
      const afterExit = yield* probe(reopened.url);
      expect(Result.isFailure(afterExit)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer), withPlatform),
  30_000,
);

it.live(
  "cancelling a draining stop allows a fresh viewer to start",
  () =>
    Effect.gen(function* () {
      const { client, call, start } = yield* viewerClient;
      const first = yield* start();
      // An incomplete HTTP request keeps server.close pending after the listening socket closes.
      const socket = yield* Effect.acquireRelease(
        Effect.sync(() =>
          createConnection({ host: "127.0.0.1", port: Number(new URL(first.url).port) }),
        ),
        (open) =>
          Effect.sync(() => {
            open.destroy();
          }),
      );
      yield* Effect.promise(() => once(socket, "connect"));
      socket.write("GET /api/trace HTTP/1.1\r\nHost: localhost\r\n");
      const pending = yield* Effect.forkScoped(
        Effect.tryPromise((signal) =>
          client.callTool({ name: "serve_stop", arguments: {} }, undefined, { signal }),
        ),
      );
      const listening = Effect.callback<boolean>((resume) => {
        const check = createConnection({
          host: "127.0.0.1",
          port: Number(new URL(first.url).port),
        });
        check.once("connect", () => {
          check.destroy();
          resume(Effect.succeed(true));
        });
        check.once("error", () => resume(Effect.succeed(false)));
        return Effect.sync(() => {
          check.destroy();
        });
      });
      const draining = yield* listening.pipe(
        Effect.repeat({
          until: (open) => !open,
          schedule: Schedule.spaced("10 millis"),
          times: 100,
        }),
      );
      expect(draining).toBe(false);
      expect(pending.pollUnsafe()).toBeUndefined();
      yield* Fiber.interrupt(pending);
      // The request is still open: the cancelled stop must not hold the viewer until it ends.
      const restarted = yield* start().pipe(Effect.timeout("5 seconds"));
      expect(restarted.alreadyRunning).toBe(false);
      const live = yield* HttpClient.get(new URL("/api/trace", restarted.url));
      expect(live.status).toBe(200);
      yield* call("serve_stop");
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer), withPlatform),
  30_000,
);

it.live(
  "link and note_add build their links on the viewer this server started",
  () =>
    Effect.gen(function* () {
      const { client, start } = yield* viewerClient;
      const first = yield* start();
      const linked = yield* Effect.promise(() =>
        client.callTool({ name: "link", arguments: { steps: [{ task: "t1" }], base: null } }),
      );
      const noted = yield* Effect.promise(() =>
        client.callTool({
          name: "note_add",
          arguments: {
            kind: "note",
            author: "human:Ada",
            session: null,
            body: "here",
            anchor: [{ task: "t1" }],
          },
        }),
      );
      const link = yield* Schema.decodeUnknownEffect(Schema.Struct({ url: Schema.String }))(
        linked.structuredContent,
      );
      const note = yield* Schema.decodeUnknownEffect(Schema.Struct({ link: Schema.String }))(
        noted.structuredContent,
      );
      expect(link.url).toBe(`${first.url}/task/t1`);
      expect(note.link).toMatch(new RegExp(`^${first.url}/note/n_`, "u"));
      yield* Effect.promise(() => client.callTool({ name: "serve_stop", arguments: {} }));
    }).pipe(Effect.scoped, withPlatform),
  30_000,
);
