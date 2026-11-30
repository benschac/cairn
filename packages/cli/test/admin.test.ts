import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { archive } from "@prddd/contract/hosted/archive";
import { Array, ConfigProvider, Effect, Exit, FileSystem, Layer, Path, Stream } from "effect";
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
      const partBytes = 64;
      let requests = 0;
      let parts: ReadonlyArray<string> = [];
      const fetch: typeof globalThis.fetch = async (input, init) => {
        requests++;
        expect(init?.redirect).toBe("error");
        const request = new Request(input, init);
        const url = new URL(request.url);
        expect(request.headers.get("authorization")).toBe("Bearer operator-test");
        // A restore uploads the file in bounded parts, then asks for them to be restored together.
        if (request.method === "PUT") {
          expect(url.pathname).toMatch(
            new RegExp("^/api/admin/restore/[0-9a-f-]{36}/" + parts.length + "$"),
          );
          parts = Array.append(parts, await request.text());
          return new Response(null, { status: 204 });
        }
        if (request.method === "POST") {
          expect(url.pathname).toMatch(/^\/api\/admin\/restore\/[0-9a-f-]{36}$/);
          expect(url.searchParams.get("parts")).toBe(String(parts.length));
          return new Response('{"d1":1,"room":0}');
        }
        expect(new URL(request.url).pathname).toBe("/api/admin/backup");
        return requests === 1 ? new Response(fixture) : new Response("", { status: 503 });
      };
      const run = (base: string, action: "backup" | "restore") =>
        transfer(base, action, file, partBytes).pipe(
          Effect.provideService(FetchHttpClient.Fetch, fetch),
        );
      yield* run("https://operator.test", "backup");
      yield* run("https://operator.test", "restore");
      const failed = yield* Effect.exit(run("https://operator.test", "backup"));
      expect(Exit.isFailure(failed)).toBe(true);
      const insecure = yield* Effect.exit(run("http://remote.test", "restore"));
      expect(Exit.isFailure(insecure)).toBe(true);
      const contents = yield* fs.readFileString(file);
      expect(contents).toBe(fixture);
      expect(parts.length).toBe(Math.ceil(fixture.length / partBytes));
      expect(parts.length).toBeGreaterThan(1);
      expect(Array.join(parts, "")).toBe(fixture);
      expect(requests).toBe(parts.length + 3);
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

it.effect("a restore over the most parts the Worker accepts fails before sending anything", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = path.join(dir, "archive.ndjson");
    yield* fs.writeFileString(
      file,
      Array.join(
        Array.makeBy(1001, () => "x"),
        "",
      ),
    );
    let requests = 0;
    const fetch: typeof globalThis.fetch = async () => {
      requests++;
      return new Response("{}");
    };
    const refused = yield* Effect.flip(
      transfer("https://operator.test", "restore", file, 1).pipe(
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    );
    expect(refused.message).toContain("at most 1000 bytes");
    expect(requests).toBe(0);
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
