import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Schema,
  Stream,
  String,
  Struct,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fileURLToPath } from "node:url";

import { vi } from "vitest";
import { withAgentBlock } from "@prddd/core/agent-block";
import { AGENTS_PATH, SKILL_PATH, shippedAgentFiles } from "../src/agent-files.ts";
import { CLI_VERSION } from "../src/observability.ts";
import { doctor, formatChecks, exitCodeOf, type CheckResult } from "../src/doctor.ts";
import { MainCheckout } from "../src/main-checkout.ts";
const stub = fileURLToPath(new URL("./fixtures/stub-claude/", import.meta.url));

const fixture = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cwd = yield* fs.makeTempDirectoryScoped();
  const init = yield* spawner.spawn(ChildProcess.make("git", ["init", "--quiet"], { cwd }));
  const initCode = yield* init.exitCode;
  expect(initCode).toBe(0);
  const directory = path.join(cwd, ".cairn");
  const file = path.join(directory, "config.json");
  const run = (env: Record<string, string> = { PATH: `${stub}:/usr/bin:/bin` }) =>
    Effect.gen(function* () {
      vi.stubEnv("PATH", env.PATH);
      const results = yield* doctor(cwd).pipe(
        Effect.provide(
          Layer.merge(
            MainCheckout.layer(cwd),
            ConfigProvider.layer(ConfigProvider.fromUnknown(env)),
          ),
        ),
      );
      return { out: formatChecks(results), code: exitCodeOf(results) };
    });
  const snapshot = Effect.gen(function* () {
    const listed = yield* fs.readDirectory(cwd, { recursive: true });
    // git itself may write under .git (for instance a hook wrapper's logs); doctor writes nothing outside it.
    const names = Array.sort(
      Array.filter(listed, (name) => name !== ".git" && !String.startsWith(".git/")(name)),
      String.Order,
    );
    return yield* Effect.forEach(names, (name) =>
      Effect.gen(function* () {
        const target = path.join(cwd, name);
        const info = yield* fs.stat(target);
        if (info.type !== "File") return [name, info.type];
        const bytes = yield* fs.readFile(target);
        return [name, bytes];
      }),
    );
  });
  return { run, fs, cwd, directory, file, snapshot };
});

it.effect(
  "checks git, config and the configured CLI before planning",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { run, fs, directory, file, snapshot } = yield* fixture();
        yield* fs.makeDirectory(directory);
        const config = '{"planner":{"source":"cli","cli":"claude"}}';
        yield* fs.writeFileString(file, config);
        const before = yield* snapshot;
        const report = yield* run();
        expect(report.code).toBe(0);
        expect(report.out).toMatch(
          /^ok +git +git version .*\nok +config +.*cli claude.*\nok +planner +claude 2.1.3 is on PATH\nwarn +agent-files +not installed\. Run prd init to add them\.$/,
        );
        const after = yield* snapshot;
        expect(after).toEqual(before);
        const missingGit = yield* run({ PATH: stub });
        expect(missingGit.code).toBe(1);
        expect(missingGit.out).toMatch(/fail +git +git was not found.*\nok +config.*\nok +planner/);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  20000,
);

it.effect(
  "reports missing and invalid configuration and uses defaults when config.json is absent",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { run, fs, directory, file } = yield* fixture();
        const missing = yield* run();
        expect(missing.code).toBe(1);
        expect(missing.out).toMatch(/fail +config +No .cairn directory.*Run prd init/);
        yield* fs.makeDirectory(directory);
        expect((yield* run()).out).toContain("no config.json; using the defaults");
        yield* fs.writeFileString(file, '{"planner":{"cli":"synthetic-private-value"}}');
        const invalid = yield* run();
        expect(invalid.code).toBe(1);
        expect(invalid.out).not.toContain("synthetic-private-value");
        expect(invalid.out).toMatch(
          /fail +config +.*planner.cli.*Fix .cairn\/config.json.*\nfail +planner +Cannot check/,
        );
        yield* fs.writeFileString(file, '{"planner":{"cli":"codex"}}');
        expect((yield* run()).out).toMatch(/fail +planner +codex was not found/);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  20000,
);

it.effect(
  "checks API and gateway variable names while keeping values private",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { run, fs, directory, file } = yield* fixture();
        yield* fs.makeDirectory(directory);
        yield* fs.writeFileString(
          file,
          '{"planner":{"source":"api","provider":"anthropic","model":"demo"}}',
        );
        const missing = yield* run();
        expect(missing.code).toBe(1);
        expect(missing.out).toMatch(
          /ok +git .*\nok +config .*\nfail +planner +ANTHROPIC_API_KEY is not set/,
        );
        yield* fs.writeFileString(
          file,
          '{"planner":{"source":"api","provider":"anthropic","model":"demo","keyEnv":"MY_KEY","gatewayTokenEnv":"TOKEN","baseUrl":"https://example.org"}}',
        );
        expect((yield* run()).out).toContain("MY_KEY is not set");
        const env = { PATH: "/usr/bin:/bin", MY_KEY: "never-print-this" };
        expect((yield* run(env)).out).toContain("TOKEN is not set");
        const pass = yield* run(Struct.assign(env, { TOKEN: "secret-token-value" }));
        expect(pass.code).toBe(0);
        expect(pass.out).not.toMatch(/never-print-this|secret-token-value/);
        yield* fs.writeFileString(
          file,
          '{"planner":{"source":"api","provider":"openai-compatible","model":"demo","baseUrl":"http://localhost:4000"}}',
        );
        expect((yield* run()).out).toMatch(/ok +planner +no key needed/);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  30000,
);

it.live(
  "interrupts a planner version probe even when the subprocess ignores SIGTERM",
  () =>
    Effect.gen(function* () {
      const { run, fs, directory } = yield* fixture();
      const path = yield* Path.Path;
      yield* fs.makeDirectory(directory);
      const cli = path.join(directory, "claude");
      const pidFile = path.join(directory, "pid");
      yield* fs.writeFileString(
        cli,
        Array.join(["#!/bin/sh", "trap '' TERM", 'echo $$ > "${0%/*}/pid"', "/bin/sleep 30"], "\n"),
      );
      yield* fs.chmod(cli, 0o755);
      const report = yield* run({ PATH: `${directory}:/usr/bin:/bin` });
      const pid = yield* fs.readFileString(pidFile);
      expect(report.code).toBe(1);
      expect(report.out).toContain("timed out");
      expect(() => process.kill(Number(pid), 0)).toThrow(
        expect.objectContaining({ code: "ESRCH" }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  20_000,
);

it.live(
  "a stalled git rev-parse exits the doctor command with a diagnostic and status 1",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const cwd = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(cwd, ".cairn"));
      const git = path.join(cwd, "git");
      yield* fs.writeFileString(
        git,
        '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "git version fixture"; else exec /bin/sleep 30; fi\n',
      );
      yield* fs.chmod(git, 0o755);
      const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
      const child = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [main, "doctor"], {
          cwd,
          env: { PATH: `${cwd}:${stub}:/usr/bin:/bin` },
        }),
      );
      const stdout = yield* Stream.mkString(Stream.decodeText(child.stdout));
      const code = yield* child.exitCode;
      expect(code).toBe(1);
      // Four lines and nothing after them: the failure sets the exit status without being logged.
      expect(stdout).toMatch(
        /^fail +git +git rev-parse timed out.*\nok +config .*\nok +planner .*\nwarn +agent-files .*\n$/,
      );
      expect(stdout).not.toContain("git init");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  25_000,
);

it.effect(
  "names git's own error when rev-parse fails inside a repository, and says so outside one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { run, fs, directory } = yield* fixture();
        const path = yield* Path.Path;
        yield* fs.makeDirectory(directory);
        const bin = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          path.join(bin, "git"),
          Array.join(
            [
              "#!/bin/sh",
              'if [ "$1" = "--version" ]; then echo "git version fixture"; exit 0; fi',
              "echo \"fatal: detected dubious ownership in repository at '/srv/repo'\" >&2",
              'echo "" >&2',
              'echo "To add an exception for this directory, call:" >&2',
              'echo "" >&2',
              'echo "\tgit config --global --add safe.directory /srv/repo" >&2',
              "exit 128",
            ],
            "\n",
          ),
        );
        yield* fs.chmod(path.join(bin, "git"), 0o755);
        const dubious = yield* run({ PATH: `${bin}:${stub}:/usr/bin:/bin` });
        expect(dubious.code).toBe(1);
        expect(dubious.out).toMatch(
          /^fail +git +git rev-parse failed: fatal: detected dubious ownership in repository at '\/srv\/repo' To add an exception for this directory, call: git config --global --add safe\.directory \/srv\/repo\. Run git rev-parse --git-common-dir and fix the reported error\.\n/,
        );
        expect(dubious.out).not.toContain("git init");
        expect(String.split("\n")(dubious.out)).toHaveLength(4);
        expect(dubious.out).toContain("safe.directory /srv/repo");

        const localBin = yield* fs.makeTempDirectoryScoped();
        const localized = path.join(localBin, "git");
        const seen = path.join(path.dirname(localized), "lc_all");
        yield* fs.writeFileString(
          localized,
          Array.join(
            [
              "#!/bin/sh",
              'if [ "$1" = "--version" ]; then echo "git version fixture"; exit 0; fi',
              `echo "$LC_ALL" > '${seen}'`,
              'if [ "$LC_ALL" = "C" ]; then echo "fatal: not a git repository (or any of the parent directories): .git" >&2',
              'else echo "fatal: kein Git-Repository (oder eines der Elternverzeichnisse): .git" >&2; fi',
              "exit 128",
            ],
            "\n",
          ),
        );
        yield* fs.chmod(localized, 0o755);
        const german = yield* run({ PATH: `${path.dirname(localized)}:${stub}:/usr/bin:/bin` });
        const recorded = yield* fs.readFileString(seen);
        expect(String.trim(recorded)).toBe("C");
        expect(german.out).toMatch(/^fail +git +Not in a git repository\./);

        const outside = yield* fs.makeTempDirectoryScoped();
        vi.stubEnv("PATH", `${stub}:/usr/bin:/bin`);
        const results = yield* doctor(outside).pipe(
          Effect.provide(
            Layer.merge(
              MainCheckout.layer(outside),
              ConfigProvider.layer(ConfigProvider.fromUnknown({})),
            ),
          ),
        );
        expect(formatChecks(results)).toMatch(
          /^fail +git +Not in a git repository\. Run git init, or run prd doctor inside your repo\.\n/,
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  20000,
);

/** What a snapshot holds under `.cairn/`, apart from `cairn.db`, which every `prd` command opens. */
const cairnOf = (entries: ReadonlyArray<ReadonlyArray<unknown>>) =>
  Array.filter(
    entries,
    ([name]) =>
      Predicate.isString(name) && String.startsWith(".cairn")(name) && name !== ".cairn/cairn.db",
  );

const agentLine = (out: string) =>
  Option.getOrElse(
    Array.findFirst(String.split("\n")(out), String.includes("agent-files")),
    () => "",
  );

it.effect(
  "warns when the repo's agent files differ from the shipped ones and says ok once they match",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { run, fs, cwd, directory, file, snapshot } = yield* fixture();
        const path = yield* Path.Path;
        const shipped = yield* shippedAgentFiles;
        const skill = path.join(cwd, SKILL_PATH);
        const agents = path.join(cwd, AGENTS_PATH);
        const old = yield* fs.readFileString(
          fileURLToPath(new URL("./fixtures/agent-files/old-skill/SKILL.md", import.meta.url)),
        );
        expect(old).not.toBe(shipped.skill);
        yield* fs.makeDirectory(directory);
        yield* fs.writeFileString(file, '{"planner":{"source":"cli","cli":"claude"}}');
        yield* fs.makeDirectory(path.dirname(skill), { recursive: true });
        const crlfAgents = yield* Effect.fromResult(
          withAgentBlock("# Mine\r\n", shipped.block),
        ).pipe(Effect.orDie);

        yield* fs.writeFileString(skill, old);
        yield* fs.writeFileString(agents, crlfAgents);
        const before = yield* snapshot;
        const stale = yield* run();
        expect(stale.code).toBe(0);
        expect(agentLine(stale.out)).toBe(
          `warn  agent-files  ${SKILL_PATH} is out of date for prddd ${CLI_VERSION}. Run prd init to refresh it.`,
        );
        const unchanged = yield* snapshot;
        expect(unchanged).toEqual(before);

        // The refresh doctor recommends: prd init, which brings the skill up to date and leaves .cairn/ alone.
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const init = yield* spawner.spawn(
          ChildProcess.make(
            process.execPath,
            [fileURLToPath(new URL("../src/main.ts", import.meta.url)), "init"],
            { cwd, env: { PATH: `${stub}:/usr/bin:/bin` } },
          ),
        );
        const printed = yield* Stream.mkString(Stream.decodeText(init.stdout));
        const initCode = yield* init.exitCode;
        expect(initCode).toBe(0);
        expect(printed).toContain(`updated  ${SKILL_PATH}`);
        const skillNow = yield* fs.readFileString(skill);
        expect(skillNow).toBe(shipped.skill);
        const refreshed = yield* snapshot;
        expect(cairnOf(refreshed)).toEqual(cairnOf(before));
        const current = yield* run();
        expect(current.code).toBe(0);
        expect(agentLine(current.out)).toBe(
          `ok    agent-files  ${SKILL_PATH} and the ${AGENTS_PATH} block match prddd ${CLI_VERSION}`,
        );

        yield* fs.writeFileString(
          agents,
          "# Mine\n\n<!-- cairn:agents -->\nan old block\n<!-- /cairn:agents -->\n",
        );
        const block2 = yield* run();
        expect(block2.code).toBe(0);
        expect(agentLine(block2.out)).toBe(
          `warn  agent-files  the ${AGENTS_PATH} block is out of date for prddd ${CLI_VERSION}. Run prd init to refresh it.`,
        );

        yield* fs.remove(agents);
        expect(agentLine((yield* run()).out)).toBe(
          `warn  agent-files  the ${AGENTS_PATH} block is out of date for prddd ${CLI_VERSION}. Run prd init to refresh it.`,
        );

        yield* fs.writeFileString(skill, old);
        yield* fs.makeDirectory(agents);
        const unreadable = yield* run();
        expect(unreadable.code).toBe(0);
        expect(agentLine(unreadable.out)).toBe(
          `warn  agent-files  ${AGENTS_PATH} is not a regular file, so prd init cannot refresh it. Fix it by hand.`,
        );
        yield* fs.remove(agents, { recursive: true });
        yield* fs.writeFileString(
          agents,
          "# Mine\n\n<!-- cairn:agents -->\nan old block\n<!-- /cairn:agents -->\n",
        );
        const both = yield* run();
        expect(agentLine(both.out)).toContain(
          `${SKILL_PATH} and the ${AGENTS_PATH} block are out of date`,
        );
        expect(both.code).toBe(0);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  20000,
);

const Level = Schema.Literals(["ok", "warn", "fail"]);
const results = (levels: ReadonlyArray<CheckResult["level"]>): Array<CheckResult> =>
  Array.map(levels, (level, index) => ({ name: "planner", level, message: `check ${index}` }));

it.prop(
  "a warn line leaves the exit status alone and only a fail makes it 1",
  [Schema.Array(Level)],
  ([levels]) => {
    expect(exitCodeOf(results(levels))).toBe(Array.contains(levels, "fail") ? 1 : 0);
  },
);

it.prop("a line starts with its level, padded to six columns", [Level], ([level]) => {
  expect(formatChecks(results([level]))).toMatch(
    new RegExp(`^${String.padEnd(6)(level)}planner      check 0$`),
  );
});
