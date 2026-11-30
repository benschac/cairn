// The stack `pnpm dev:hosted` starts, run for real: the Worker through `alchemy dev` and the viewer
// through Vite, each test on a data directory of its own, an environment with no Cloudflare variable
// and an empty `HOME`. It starts processes, so `pnpm check` does not run it: `pnpm test:local-stack`
// does (spec.hosted-launch.local-development.pnpm-dev-hosted).
//
// Not here yet: the owner who creates a PRD, stops the stack and finds it again, and `--reset`,
// which need a signed-in person (`signedIn`, spec.hosted-launch.local-development.sign-in-and-seed-data);
// and the `scheduled:` line, which the Worker does not print yet.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Unauthenticated } from "@prddd/contract/hosted";
import { NodeServices } from "@effect/platform-node";
import {
  Array,
  Cause,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Predicate,
  Record,
  Ref,
  Schedule,
  Schema,
  type Scope,
  String,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import { portIsFree, RUNNING_FILE, Running, startedStack } from "./harness.ts";
import { type LocalPlan, localPlanOf } from "./plan.ts";

const REPO = join(import.meta.dirname, "../..");
const ROBOTS_HANDLER = join(REPO, "apps/hosted/src/http/public.ts");
/** The line of `/robots.txt` the reload test rewrites, and what it becomes. */
const ROBOTS_LINE = "Allow: /explore";
const MARKER = "Allow: /explore-edited-by-local-stack-test";

/** A start takes up to a minute, and a test starts one stack or two. */
const TEST_TIMEOUT = 4 * 60_000;

/** How long a closed stack may take to let go of its ports. */
const RELEASED_WITHIN = "20 seconds";

const isCloudflareName = (name: string) =>
  String.startsWith("CLOUDFLARE_")(name) || String.startsWith("CF_")(name);

/**
 * Runs `use` with this process's environment as a fresh machine's: no Cloudflare variable, and a
 * `HOME` that is an empty directory. Puts both back afterwards.
 */
const onAFreshMachine = async <A>(home: string, use: () => Promise<A>): Promise<A> => {
  const touched = Record.filter(
    process.env,
    (_value, name) => name === "HOME" || isCloudflareName(name),
  );
  Array.forEach(Record.keys(touched), (name) => {
    delete process.env[name];
  });
  process.env["HOME"] = home;
  try {
    return await use();
  } finally {
    Array.forEach(Record.toEntries(touched), ([name, value]) => {
      process.env[name] = value;
    });
  }
};

/**
 * Runs `program` on a temporary checkout: the data directory and ports `localPlanOf` gives it, with
 * the environment of a fresh machine. The Worker, the viewer and the directory are gone afterwards.
 */
const onATemporaryStack = <A, E>(
  program: (
    plan: LocalPlan,
  ) => Effect.Effect<
    A,
    E,
    | Scope.Scope
    | FileSystem.FileSystem
    | Path.Path
    | HttpClient.HttpClient
    | ChildProcessSpawner.ChildProcessSpawner
  >,
) => {
  const root = mkdtempSync(join(tmpdir(), "cairn-local-stack-"));
  const home = mkdtempSync(join(tmpdir(), "cairn-local-stack-home-"));
  return onAFreshMachine(home, () =>
    Effect.runPromise(
      localPlanOf(root, portIsFree).pipe(
        Effect.flatMap(program),
        Effect.scoped,
        Effect.provide([NodeServices.layer, FetchHttpClient.layer]),
      ),
    ),
  ).finally(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
};

const get = (url: string) => HttpClient.get(url);

const started = (plan: LocalPlan, reset: boolean, onLine?: (line: string) => Effect.Effect<void>) =>
  startedStack({
    dataDir: plan.dataDir,
    ports: plan.ports,
    reset,
    ...(onLine === undefined ? {} : { onLine }),
  });

await test(
  "the stack prints an open address, serves the viewer and answers the API as a stranger",
  { timeout: TEST_TIMEOUT },
  async () => {
    const seen = await onATemporaryStack((plan) =>
      Effect.gen(function* () {
        // What the command would print: the lines `onLine` is given, not those the stack keeps.
        const printed = yield* Ref.make(Array.empty<string>());
        const stack = yield* started(plan, false, (line) =>
          Ref.update(printed, Array.append(line)),
        );
        const lines = yield* Ref.get(printed);
        const opened = Array.findFirst(lines, (line) =>
          Option.fromNullishOr(/^ {2}open {5}(http:\/\/localhost:\d+)$/.exec(line)).pipe(
            Option.flatMap(Array.get(1)),
          ),
        );
        assert.ok(Option.isSome(opened), `no open line in ${Array.join(lines, "\n")}`);
        const page = yield* get(opened.value);
        const me = yield* get(`${stack.address}/api/me`);
        const body = yield* me.json;
        return {
          opened,
          address: stack.address,
          pageStatus: page.status,
          pageType: Option.fromNullishOr(page.headers["content-type"]),
          pageText: yield* page.text,
          meStatus: me.status,
          error: yield* Schema.decodeUnknownEffect(Unauthenticated)(body),
        };
      }),
    );
    assert.deepEqual(seen.opened, Option.some(seen.address));
    assert.equal(seen.pageStatus, 200);
    assert.match(
      Option.getOrElse(seen.pageType, () => ""),
      /^text\/html/,
    );
    assert.match(seen.pageText, /<title>prddd<\/title>/);
    assert.match(seen.pageText, /<div id="root"><\/div>/);
    assert.equal(seen.meStatus, 401);
    assert.equal(seen.error.code, "unauthenticated");
  },
);

await test(
  "an edit to the Worker's code reaches the running stack without a restart",
  { timeout: TEST_TIMEOUT },
  async () => {
    const { before, after, text } = await onATemporaryStack((plan) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        // The way back puts the one string back and leaves anything else in the file as it is.
        yield* Effect.addFinalizer(() =>
          fs.readFileString(ROBOTS_HANDLER).pipe(
            Effect.flatMap((current) =>
              fs.writeFileString(ROBOTS_HANDLER, String.replace(MARKER, ROBOTS_LINE)(current)),
            ),
            Effect.orDie,
          ),
        );
        const original = yield* fs.readFileString(ROBOTS_HANDLER);
        const stack = yield* started(plan, false);
        const running = yield* fs.readFileString(join(plan.dataDir, RUNNING_FILE));

        yield* fs.writeFileString(ROBOTS_HANDLER, String.replace(ROBOTS_LINE, MARKER)(original));
        // While the Worker reloads nothing, or something else, may answer: ask again.
        const robots = get(`${stack.address}/robots.txt`).pipe(
          Effect.flatMap((response) => response.text),
          Effect.orElseSucceed(() => ""),
        );
        const found = yield* robots.pipe(
          Effect.repeat({
            schedule: Schedule.spaced("250 millis"),
            until: (body) => String.includes(MARKER)(body),
          }),
          Effect.timeout("15 seconds"),
        );
        return {
          before: running,
          after: yield* fs.readFileString(join(plan.dataDir, RUNNING_FILE)),
          text: found,
        };
      }),
    );
    // The command's own process is the one that answered: its claim on the directory was not remade.
    assert.equal(after, before);
    assert.ok(String.includes(MARKER)(text));
  },
);

await test(
  "a second start on a data directory in use is refused with the first's address",
  { timeout: TEST_TIMEOUT },
  async () => {
    const seen = await onATemporaryStack((plan) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const first = yield* started(plan, false);
        // Even a start that asks to reset leaves the first one's data alone.
        const refusal = yield* started(plan, true).pipe(Effect.scoped, Effect.flip);
        const claim = yield* fs
          .readFileString(join(plan.dataDir, RUNNING_FILE))
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Running))));
        return { first, refusal, claim };
      }),
    );
    assert.ok(Predicate.isTagged(seen.refusal, "AlreadyRunning"));
    assert.equal(seen.refusal.address, seen.first.address);
    assert.match(seen.refusal.message, new RegExp(seen.first.address));
    assert.deepEqual(seen.claim, { pid: process.pid, address: seen.first.address });
  },
);

await test(
  "two starts at once on one data directory: one runs and the other is refused",
  { timeout: TEST_TIMEOUT },
  async () => {
    const results = await onATemporaryStack((plan) =>
      Effect.all([Effect.exit(started(plan, true)), Effect.exit(started(plan, true))], {
        concurrency: "unbounded",
      }),
    );
    const refused = Array.filter(results, Exit.isFailure);
    assert.equal(Array.length(results) - Array.length(refused), 1, "exactly one start runs");
    assert.deepEqual(
      Array.map(refused, (exit) => Predicate.isTagged(Cause.squash(exit.cause), "AlreadyRunning")),
      [true],
    );
  },
);

await test(
  "after the scope closes both ports are free and running.json is gone",
  { timeout: TEST_TIMEOUT },
  async () => {
    const after = await onATemporaryStack((plan) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const stack = yield* started(plan, false);
            // Both are taken while it runs.
            const taken = yield* Effect.all([
              portIsFree(plan.ports.web),
              portIsFree(plan.ports.worker),
            ]);
            assert.deepEqual(taken, [false, false]);
            const claimed = yield* fs.exists(join(plan.dataDir, RUNNING_FILE));
            assert.ok(claimed);
            return stack;
          }),
        );
        const released = Effect.all([portIsFree(plan.ports.web), portIsFree(plan.ports.worker)]);
        const ports = yield* released.pipe(
          Effect.repeat({
            schedule: Schedule.spaced("250 millis"),
            until: (free) => Array.every(free, Predicate.isTruthy),
          }),
          Effect.timeout(RELEASED_WITHIN),
        );
        return { ports, running: yield* fs.exists(join(plan.dataDir, RUNNING_FILE)) };
      }),
    );
    assert.deepEqual(after, { ports: [true, true], running: false });
  },
);
