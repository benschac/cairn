import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { safeRemote } from "@prddd/contract";
import { ConfigProvider, Effect, FileSystem, Option, Path, Record, Result, Redacted } from "effect";
import { credentialsFor, saveCredential, agentCredential } from "../src/credentials.ts";
import { documentAddress } from "../src/hosted-client.ts";

it.effect(
  "accepts a hosted document URL and rejects credential-bearing or insecure addresses",
  () =>
    Effect.gen(function* () {
      const route = "/w/w_123456789012/d/doc_abcdefgh1234-my-prd";
      const doc = yield* documentAddress("https://cairn.example" + route);
      expect(doc).toEqual({
        origin: "https://cairn.example",
        workspaceId: "w_123456789012",
        documentId: "doc_abcdefgh1234",
      });
      const bad = yield* Effect.result(
        documentAddress("https://person:password@cairn.example" + route),
      );
      expect(Result.isFailure(bad)).toBe(true);
      expect(safeRemote("https://name:password@example.com/team/repo.git?token=test")).toBe(
        "https://example.com/team/repo.git",
      );
      expect(safeRemote("https://example.com/team/repo.git")).toBe(
        "https://example.com/team/repo.git",
      );
      expect(safeRemote("/home/private/repo")).toBeNull();
    }),
);
it.live(
  "serializes concurrent credentials into a 0600 machine file and honors the environment override",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const origin = "https://example.com";
        yield* Effect.all(
          [
            saveCredential(origin, Redacted.make("person")),
            saveCredential(origin, Redacted.make("agent"), "ci"),
          ],
          { concurrency: 2 },
        );
        const saved = yield* credentialsFor(origin);
        expect(saved.session === null ? null : Redacted.value(saved.session)).toBe("person");
        expect(Redacted.value(Option.getOrThrow(Record.get(saved.agents, "ci")))).toBe("agent");
        const fromEnv = yield* agentCredential(origin, "ci");
        expect(Redacted.value(Option.getOrThrow(fromEnv))).toBe("override");
        const other = yield* Effect.result(agentCredential("https://untrusted.example", "ci"));
        expect(Result.isFailure(other)).toBe(true);
        const stat = yield* fs.stat(path.join(home, ".config", "cairn", "credentials.json"));
        expect(stat.mode & 0o777).toBe(0o600);
      }).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({ HOME: home, CAIRN_AGENT_TOKEN: "override" }),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
