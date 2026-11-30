import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Array, Effect, pipe, Predicate, Schema, String } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import {
  childEnvOf,
  HOSTED_DECLARATION,
  LOCAL_STAGE,
  localRunner,
  PORT_VARIABLE,
  runnerArgs,
  RunnerFailed,
} from "./runner.ts";

const REPO = join(import.meta.dirname, "../..");
const FIXTURE = join(import.meta.dirname, "fixtures/second-bucket/alchemy.run.ts");

/** What the fixture Worker answers. */
const Answer = Schema.Struct({ bindings: Schema.Array(Schema.String), setting: Schema.String });

/** A port nothing listens on, asked of the system. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        Predicate.isNull(address) || Predicate.isString(address)
          ? reject(new Error("no port"))
          : resolve(address.port),
      );
    });
  });

const tracked = (...patterns: ReadonlyArray<string>) =>
  pipe(
    spawnSync("git", Array.appendAll(["ls-files", "--"], patterns), { cwd: REPO, encoding: "utf8" })
      .stdout,
    String.split("\n"),
    Array.filter(String.isNonEmpty),
  );

await test("a bucket added to the declaration is bound locally, with nothing told to the runner", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "prddd-dev-hosted-"));
  // A `.env` left in the data directory is not read: its setting never reaches the Worker.
  writeFileSync(join(dataDir, ".env"), "FIXTURE_SETTING=from-the-env-file\n");
  const port = await freePort();
  try {
    const { answer, stopped } = await Effect.runPromise(
      Effect.gen(function* () {
        const body = yield* Effect.scoped(
          Effect.gen(function* () {
            const stack = yield* localRunner({
              declaration: FIXTURE,
              dataDir,
              ports: { worker: port },
              env: {},
            });
            assert.equal(stack.address, `http://localhost:${port}`);
            const response = yield* HttpClient.get(stack.address);
            return yield* response.json;
          }),
        );
        // Closing the scope stopped the child: nothing answers at the address any more.
        const after = yield* Effect.isFailure(HttpClient.get(`http://localhost:${port}`));
        return {
          answer: Schema.decodeUnknownSync(Answer)(body),
          stopped: after,
        };
      }).pipe(Effect.provide([NodeServices.layer, FetchHttpClient.layer])),
    );
    const keys = answer.bindings;
    assert.ok(Array.contains(keys, "FIRST"), `FIRST is not among ${Array.join(keys, ", ")}`);
    assert.ok(Array.contains(keys, "SECOND"), `SECOND is not among ${Array.join(keys, ", ")}`);
    assert.equal(answer.setting, "unset");
    assert.ok(stopped, "the Worker still answers after the runner's scope closed");
    assert.deepEqual(runnerArgs(FIXTURE), [
      "dev",
      "--no-input",
      "--env-file",
      "/dev/null",
      "--stage",
      LOCAL_STAGE,
      FIXTURE,
    ]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

await test("a run that fails is an error with the child's output, not a wait", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "prddd-dev-hosted-"));
  // The port is taken, and the fixture's Worker does not move to another.
  const taken = createServer();
  await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
  const address = taken.address();
  const port = Predicate.isNull(address) || Predicate.isString(address) ? 0 : address.port;
  try {
    const error = await Effect.runPromise(
      localRunner({ declaration: FIXTURE, dataDir, ports: { worker: port }, env: {} }).pipe(
        Effect.scoped,
        Effect.flip,
        Effect.provide(NodeServices.layer),
      ),
    );
    assert.ok(Schema.is(RunnerFailed)(error));
    assert.equal(error.reason, "run-failed");
    // The cause, which `alchemy dev` prints after the line that says the run failed.
    assert.match(Array.join(error.output, "\n"), new RegExp(`Could not bind to port ${port}`));
  } finally {
    taken.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

await test("a Worker that is not ready in time is an error", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "prddd-dev-hosted-"));
  const port = await freePort();
  try {
    const error = await Effect.runPromise(
      localRunner({
        declaration: FIXTURE,
        dataDir,
        ports: { worker: port },
        env: {},
        readyWithin: "1 millis",
      }).pipe(Effect.scoped, Effect.flip, Effect.provide(NodeServices.layer)),
    );
    assert.ok(Schema.is(RunnerFailed)(error));
    assert.equal(error.reason, "timed-out");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

await test("the child's environment holds no Cloudflare variable, from the parent or the settings", () => {
  const env = childEnvOf(
    { PATH: "/bin", HOME: "/home/ada", CLOUDFLARE_API_TOKEN: "parent", EDITOR: "vi" },
    {
      dataDir: "/data",
      env: { A_SETTING: "kept", CF_ACCOUNT_ID: "settings" },
      ports: { worker: 4460 },
    },
  );
  assert.deepEqual(env, {
    PATH: "/bin",
    HOME: "/home/ada",
    A_SETTING: "kept",
    [PORT_VARIABLE]: "4460",
    // An empty home of the runner's own: the machine's Alchemy profile is out of reach.
    ALCHEMY_HOME: "/data/alchemy-home",
    ALCHEMY_TELEMETRY_DISABLED: "1",
  });
});

await test("no Wrangler file exists anywhere in the repo", () => {
  assert.deepEqual(tracked("*wrangler.toml", "*wrangler.json", "*wrangler.jsonc"), []);
});

await test("the local runner and the deploy run the same declaration", () => {
  const scripts = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ scripts: Schema.Struct({ deploy: Schema.String, plan: Schema.String }) }),
    ),
  )(readFileSync(join(REPO, "apps/hosted/package.json"), "utf8")).scripts;
  // `alchemy deploy` with no entry runs `alchemy.run.ts` in its own directory, `apps/hosted`:
  // after the command come only options and the stage, never a file.
  assert.match(scripts.deploy, /alchemy deploy( --[a-z-]+| "?\$\{[A-Z_]+:-prod\}"?)+$/);
  assert.match(scripts.plan, /alchemy plan( --[a-z-]+| "?\$\{[A-Z_]+:-prod\}"?)+$/);
  // `pnpm dev:hosted` passes its arguments to the command, which starts the runner on the one
  // declaration through `startedStack`: no other path to an `alchemy.run.ts` is named.
  const root = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ scripts: Schema.Record(Schema.String, Schema.String) })),
  )(readFileSync(join(REPO, "package.json"), "utf8")).scripts;
  assert.equal(root["dev:hosted"], "node scripts/dev-hosted/dev-hosted.ts");
  const command = readFileSync(join(REPO, "scripts/dev-hosted/dev-hosted.ts"), "utf8");
  const harness = readFileSync(join(REPO, "scripts/dev-hosted/harness.ts"), "utf8");
  assert.match(command, /startedStack\(/);
  assert.match(harness, /localRunner\(\{\s+declaration: HOSTED_DECLARATION,/);
  assert.deepEqual(
    Array.filter([command, harness], (text) => /alchemy\.run/.test(text)),
    [],
    "the command names the declaration through HOSTED_DECLARATION, never by path",
  );
  // The runner's path is absolute, since the child does not start in the checkout.
  assert.equal(HOSTED_DECLARATION, join(REPO, "apps/hosted/alchemy.run.ts"));
  assert.deepEqual(tracked("apps/hosted/*alchemy.run.*"), ["apps/hosted/alchemy.run.ts"]);
});

await test("nothing under scripts/dev-hosted repeats a binding of the hosted declaration", () => {
  // The names bound in the declaration's `env`, which `apps/hosted/src/env.ts` types the Worker by.
  const bindings = pipe(
    readFileSync(HOSTED_DECLARATION, "utf8"),
    String.split("\n"),
    // A key of the Worker's `env`, or a binding `WorkerEnv` adds by hand, such as the assets.
    Array.flatMap((line) =>
      Array.fromNullishOr(/^ {2,4}(?:readonly )?([A-Z][A-Z0-9_]*): /.exec(line)?.[1]),
    ),
  );
  // The declaration binds a database, a bucket, the rooms, mail and its settings.
  assert.ok(bindings.length >= 5, `only ${bindings.length} bindings were read`);
  const repeats = pipe(
    tracked("scripts/dev-hosted"),
    Array.filter((file) => !String.includes("/fixtures/")(file)),
    Array.flatMap((file) => {
      const text = readFileSync(join(REPO, file), "utf8");
      return pipe(
        bindings,
        Array.filter((name) => new RegExp(`\\b${name}\\b`).test(text)),
        Array.map((name) => `${file}: ${name}`),
      );
    }),
  );
  assert.deepEqual(repeats, []);
});
