import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, ConfigProvider, Effect, FileSystem, Layer, Path, Record, Schema } from "effect";
import { MainCheckout } from "../src/main-checkout.ts";
import { Redactor, RedactionSourceError } from "../src/redactor.ts";

const SHELL = { API_KEY: "currentEnvValue", CUSTOM_GATEWAY: "shellOnlyCredential" };

const run = (files: Record<string, string>, log: string, env: Record<string, string> = SHELL) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      yield* Effect.forEach(Record.toEntries(files), ([name, body]) =>
        Effect.andThen(
          fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true }),
          fs.writeFileString(path.join(root, name), body),
        ),
      );
      return yield* Redactor.use((service) => service.redact(log)).pipe(
        Effect.provide(Redactor.layer.pipe(Layer.provide(MainCheckout.fixed(root)))),
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer));

it.effect(
  "redacts every file assignment, its current environment value, and configured deny strings",
  () =>
    Effect.gen(function* () {
      const result = yield* run(
        {
          ".env": 'export API_KEY="firstFileValue"\nAPI_KEY=secondFileValue # newer\nPORT=3000\n',
          ".env.local": "LOCAL='multi\nline value'\n",
          ".cairn/config.json": '{"redact":{"deny":["denyValue"]}}',
        },
        '{"text":"firstFileValue secondFileValue currentEnvValue multi\\nline value denyValue 3000"}',
      );
      expect(result.log).toBe(
        '{"text":"[REDACTED:env] [REDACTED:env] [REDACTED:env] [REDACTED:env] [REDACTED:deny] 3000"}',
      );
      expect(result.redactions).toEqual({ env: 4, deny: 1 });
    }),
);

it.effect("fails without disclosing malformed source content", () =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(run({ ".env": 'KEY="secret-unclosed\n' }, '{"safe":true}'));
    expect(failure).toBeInstanceOf(RedactionSourceError);
    expect(failure.message).not.toContain("secret-unclosed");
  }),
);

it.effect("accepts dotenv colon assignments and protects configured shell-only credentials", () =>
  Effect.gen(function* () {
    const result = yield* run(
      {
        ".env": "COLON: colonValue",
        ".cairn/config.json": '{"planner":{"gatewayTokenEnv":"CUSTOM_GATEWAY"}}',
      },
      '{"text":"colonValue shellOnlyCredential"}',
    );
    expect(result.log).toBe('{"text":"[REDACTED:env] [REDACTED:env]"}');
  }),
);

it.effect("protects every provider's default key variable set only in the shell", () =>
  Effect.gen(function* () {
    const result = yield* run({}, '{"text":"compatibleShellKey routerShellKey"}', {
      OPENAI_COMPATIBLE_API_KEY: "compatibleShellKey",
      OPENROUTER_API_KEY: "routerShellKey",
    });
    expect(result.log).toBe('{"text":"[REDACTED:env] [REDACTED:env]"}');
  }),
);

it.effect("reads a direnv .envrc's assignments past the shell commands beside them", () =>
  Effect.gen(function* () {
    const result = yield* run(
      { ".envrc": "use flake\nlayout node\nexport DIRENV_KEY=longsecretvalue\ndotenv\n" },
      '{"text":"longsecretvalue"}',
      {},
    );
    expect(result.log).toBe('{"text":"[REDACTED:env]"}');
    // A line that assigns but does not parse still fails closed.
    const failure = yield* Effect.flip(
      run({ ".envrc": 'use flake\nexport KEY="secret-unclosed\n' }, '{"safe":true}', {}),
    );
    expect(failure).toBeInstanceOf(RedactionSourceError);
  }),
);

it.effect("redacts a short configured credential that a short .env value would not be", () =>
  Effect.gen(function* () {
    const result = yield* run(
      {
        ".env": "PORT=3000\n",
        ".cairn/config.json": '{"planner":{"gatewayTokenEnv":"CUSTOM_GATEWAY"}}',
      },
      '{"text":"tok3n6 3000"}',
      { CUSTOM_GATEWAY: "tok3n6" },
    );
    expect(result.log).toBe('{"text":"[REDACTED:env] 3000"}');
  }),
);

it.effect("skips only direnv's own directives in .envrc and refuses any other shell line", () =>
  Effect.gen(function* () {
    const directives = [
      "# direnv",
      "",
      "use flake",
      "layout node",
      "dotenv",
      "dotenv_if_exists .env.local",
      "dotenv .env.shared",
      "source_env",
      "source_env_if_exists .envrc.private",
      "PATH_add bin",
      "path_add PYTHONPATH lib",
      "watch_file flake.nix",
      "watch_dir nix",
      "strict_env",
      "unstrict_env",
      "direnv_version 2.32.0",
      "export DIRENV_KEY=longsecretvalue",
    ];
    const result = yield* run(
      {
        ".envrc": Array.join(directives, "\n") + "\n",
        ".env.shared": "SHARED_KEY=sharedsecretvalue\n",
      },
      '{"text":"longsecretvalue sharedsecretvalue"}',
      {},
    );
    expect(result.log).toBe('{"text":"[REDACTED:env] [REDACTED:env]"}');
    // A directive that loads a file prddd does not read leaves the file unreadable.
    const loaders = [
      "dotenv config/secrets.env",
      "dotenv_if_exists config/secrets.env",
      "dotenv .envdir",
      "dotenv .env*",
      "source_env ..",
      "source_env config/.envrc",
      "source_env_if_exists ../.envrc",
      "source_up",
      "source_up .envrc",
      "source_up_if_exists",
      "source_url https://example.com/env sha256-abc",
    ];
    const refused = yield* Effect.forEach(loaders, (loader) =>
      Effect.flip(
        run(
          {
            ".envrc": "use flake\n" + loader + "\n",
            "config/secrets.env": "SERVICE_TOKEN=private-value\n",
            ".envdir/.env": "SERVICE_TOKEN=private-value\n",
          },
          '{"text":"private-value"}',
          {},
        ),
      ),
    );
    expect(Array.map(refused, Schema.is(RedactionSourceError))).toEqual(
      Array.map(loaders, () => true),
    );
    // A secret set from a literal by a line that is no directive leaves the file unreadable.
    const failure = yield* Effect.flip(
      run(
        { ".envrc": "use flake\nread -r SERVICE_TOKEN <<< 'private-value'\n" },
        '{"text":"private-value"}',
        {},
      ),
    );
    expect(failure).toBeInstanceOf(RedactionSourceError);
  }),
);
