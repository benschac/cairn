import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpServer } from "effect/http";
import { sandbox, withPlatform } from "./equivalence.ts";
import { clientFor } from "./fixtures/mcp-client.ts";

const StructuredError = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const started = Schema.Struct({ url: Schema.String, alreadyRunning: Schema.Boolean });
const probe = (url: string) => HttpClient.get(new URL("/api/trace", url)).pipe(Effect.result);

it.live(
  "the MCP viewer owns one listening port per server and releases it on stop and EOF",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      yield* repo.seed(
        "# Store {#prd.store}",
        "# Store {#spec.store}\n\n- Implements: `prd.store`",
        true,
      );
      const freePort = yield* HttpServer.addressFormattedWith((address) =>
        Effect.succeed(new URL(address).port),
      ).pipe(Effect.provide(NodeHttpServer.layerTest));
      const client = yield* clientFor(repo.root, { CAIRN_PRESENCE_PORT: freePort });
      const call = (name: string) => Effect.promise(() => client.callTool({ name, arguments: {} }));
      const start = Effect.fn("startTestViewer")(function* () {
        const { structuredContent, isError } = yield* call("serve_start");
        if (isError === true) return yield* Effect.die(StructuredError(structuredContent));
        return yield* Schema.decodeUnknownEffect(started)(structuredContent);
      });
      const first = yield* start();
      expect(first.alreadyRunning).toBe(false);
      const again = yield* start();
      expect(again).toEqual({ url: first.url, alreadyRunning: true });
      const second = yield* clientFor(repo.root, { CAIRN_PRESENCE_PORT: freePort });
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
      const reopened = yield* start();
      yield* Effect.promise(() => client.close());
      const afterExit = yield* probe(reopened.url);
      expect(Result.isFailure(afterExit)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer), withPlatform),
  30_000,
);
