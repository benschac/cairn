import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { archive } from "@prddd/contract/hosted/archive";
import { ConfigProvider, Effect, Exit, FileSystem, Layer, Path, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { transfer } from "../src/commands/admin.ts";

it.effect(
  "admin transfer streams both directions, rejects unsafe origins and preserves the previous file after a failed backup",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const file = path.join(dir, "archive.ndjson");
      const fixture = yield* archive(
        "test",
        Stream.make({ type: "d1", table: "workspaces", row: { id: "ws" } } as const),
      ).pipe(Stream.decodeText(), Stream.mkString);
      let requests = 0;
      const fetch: typeof globalThis.fetch = async (input, init) => {
        requests++;
        expect(init?.redirect).toBe("error");
        const request = new Request(input, init);
        expect(request.headers.get("authorization")).toBe("Bearer operator-test");
        if (request.method === "POST") {
          expect(new URL(request.url).pathname).toBe("/api/admin/restore");
          expect(await request.text()).toBe(fixture);
          return new Response('{"d1":1,"room":0}');
        }
        expect(new URL(request.url).pathname).toBe("/api/admin/backup");
        return requests === 1 ? new Response(fixture) : new Response("", { status: 503 });
      };
      const run = (base: string, action: "backup" | "restore") =>
        transfer(base, action, file).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
      yield* run("https://operator.test", "backup");
      yield* run("https://operator.test", "restore");
      const failed = yield* Effect.exit(run("https://operator.test", "backup"));
      expect(Exit.isFailure(failed)).toBe(true);
      const insecure = yield* Effect.exit(run("http://remote.test", "restore"));
      expect(Exit.isFailure(insecure)).toBe(true);
      const contents = yield* fs.readFileString(file);
      expect(contents).toBe(fixture);
      expect(requests).toBe(3);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          NodeServices.layer,
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({ CAIRN_OPERATOR_TOKEN: "operator-test" }),
          ),
        ),
      ),
    ),
);

it.effect("a backup that ends without its trailer fails and leaves the previous file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = path.join(dir, "archive.ndjson");
    yield* fs.writeFileString(file, "previous backup\n");
    const truncated =
      '{"type":"header","formatVersion":1,"appVersion":"test","createdAt":"2026-11-30T00:00:00.000Z"}\n';
    const fetch: typeof globalThis.fetch = async () => new Response(truncated);
    const failed = yield* Effect.exit(
      transfer("https://operator.test", "backup", file).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    );
    expect(Exit.isFailure(failed)).toBe(true);
    const contents = yield* fs.readFileString(file);
    expect(contents).toBe("previous backup\n");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        NodeServices.layer,
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({ CAIRN_OPERATOR_TOKEN: "operator-test" }),
        ),
      ),
    ),
  ),
);
