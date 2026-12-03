import { defaultConfig, type Config as PrdddConfig } from "@prddd/contract";
import { agentBlockOf } from "@prddd/core/agent-block";
import {
  Array,
  Config,
  Result,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Redacted,
  Stream,
  String,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { AGENTS_PATH, SKILL_PATH, shippedAgentFiles } from "./agent-files.ts";
import { CliNotFound } from "./cli-model.ts";
import { MainCheckout } from "./main-checkout.ts";
import { DEFAULT_KEY_VARIABLES } from "./models.ts";
import { CLI_VERSION } from "./observability.ts";
import { CAIRN_DIRECTORY, loadConfig } from "./workspace.ts";

/** How a check came out: `warn` is reported but does not fail `prd doctor`. */
export type CheckLevel = "ok" | "warn" | "fail";

export interface CheckResult {
  readonly name: "git" | "config" | "planner" | "agent-files";
  readonly level: CheckLevel;
  readonly message: string;
}

const check = (name: CheckResult["name"], level: CheckLevel, message: string): CheckResult => ({
  name,
  level,
  message: String.replace(/\s+/g, " ")(message),
});

const version = Effect.fn("doctor.version")(function* (command: string, missing: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, ["--version"], {
          stdin: "ignore",
          stderr: "ignore",
          forceKillAfter: "250 millis",
        }),
      );
      const output = yield* Stream.mkString(Stream.decodeText(child.stdout));
      const code = yield* child.exitCode;
      return code === 0
        ? Result.succeed(String.trim(output))
        : Result.fail(
            `${command} --version exited with status ${code}. Run ${command} --version and fix the reported error.`,
          );
    }),
  ).pipe(
    Effect.timeout("5 seconds"),
    Effect.catchTag("TimeoutError", () =>
      Effect.succeed(
        Result.fail(
          `${command} --version timed out after 5 seconds. Run ${command} --version and check why it hangs.`,
        ),
      ),
    ),
    Effect.catch((error) =>
      Effect.succeed(
        Result.fail(
          Predicate.isTagged("NotFound")(error.reason)
            ? missing
            : `Could not run ${command} --version. Check the executable and its permissions.`,
        ),
      ),
    ),
  );
});

/** How git words a directory outside any repository. */
const NOT_A_REPOSITORY = /not a git repository/iu;

const gitCheck = Effect.fn("doctor.git")(function* () {
  const checkout = yield* MainCheckout;
  const installed = yield* version("git", "git was not found on PATH. Install git.");
  if (Result.isFailure(installed))
    return {
      root: Option.none<string>(),
      result: check("git", "fail", installed.failure),
    };
  const lookup = yield* checkout.root.pipe(Effect.timeout("5 seconds"), Effect.result);
  if (Result.isFailure(lookup))
    return {
      root: Option.none<string>(),
      result: check(
        "git",
        "fail",
        Predicate.isTagged("TimeoutError")(lookup.failure)
          ? "git rev-parse timed out after 5 seconds. Run git rev-parse --git-common-dir and check why it hangs."
          : Option.isSome(String.match(NOT_A_REPOSITORY)(lookup.failure.reason))
            ? "Not in a git repository. Run git init, or run prd doctor inside your repo."
            : `git rev-parse failed: ${lookup.failure.reason}. Run git rev-parse --git-common-dir and fix the reported error.`,
      ),
    };
  return {
    root: Option.some(lookup.success),
    result: check("git", "ok", `${installed.success}, in ${lookup.success}`),
  };
});

const configCheck = Effect.fn("doctor.config")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, CAIRN_DIRECTORY);
  if (!(yield* fs.exists(directory)))
    return {
      config: Option.some(defaultConfig),
      result: check("config", "fail", `No .cairn directory in ${root}. Run prd init.`),
    };
  if ((yield* fs.stat(directory)).type !== "Directory")
    return {
      config: Option.none<PrdddConfig>(),
      result: check(
        "config",
        "fail",
        `${directory} must be a directory. Fix .cairn and run prd init.`,
      ),
    };
  const config = yield* loadConfig.pipe(Effect.provide(MainCheckout.fixed(root)));
  const present = yield* fs.exists(path.join(directory, "config.json"));
  const planner = config.planner;
  return {
    config: Option.some(config),
    result: check(
      "config",
      "ok",
      present
        ? `.cairn/config.json decodes (planner: ${planner.source} ${planner.source === "cli" ? planner.cli : planner.provider})`
        : "no config.json; using the defaults",
    ),
  };
});

const hasSecret = (variable: string) =>
  Config.Redacted(variable).pipe(
    Effect.map((value) => String.isNonEmpty(Redacted.value(value))),
    Effect.orElseSucceed(() => false),
  );

const plannerCheck = Effect.fn("doctor.planner")(function* ({ planner }: PrdddConfig) {
  if (planner.source === "cli") {
    const installed = yield* version(planner.cli, new CliNotFound({ cli: planner.cli }).message);
    return Result.match(installed, {
      onFailure: (reason) => check("planner", "fail", reason),
      onSuccess: (output) => check("planner", "ok", `${output} is on PATH`),
    });
  }
  const variable = Option.getOrElse(
    Option.fromUndefinedOr(planner.keyEnv),
    () => DEFAULT_KEY_VARIABLES[planner.provider],
  );
  const present = yield* hasSecret(variable);
  if (!present && planner.provider !== "openai-compatible")
    return check(
      "planner",
      "fail",
      `${variable} is not set. Set it in the environment, or name another variable in planner.keyEnv in .cairn/config.json.`,
    );
  if (
    Predicate.isNotUndefined(planner.gatewayTokenEnv) &&
    !(yield* hasSecret(planner.gatewayTokenEnv))
  )
    return check(
      "planner",
      "fail",
      `${planner.gatewayTokenEnv} is not set. Set it in the environment, or remove planner.gatewayTokenEnv from .cairn/config.json.`,
    );
  return check(
    "planner",
    "ok",
    present ? `${variable} is set` : "no key needed for openai-compatible",
  );
});

/**
 * The text of `relative` under `root`, with a leading byte order mark kept, or nothing when there is no
 * such file. Anything else in the way, or a read that fails, is a message for the report.
 */
const textIn = Effect.fn("doctor.textIn")(function* (root: string, relative: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const location = path.join(root, relative);
  const info = yield* fs.stat(location).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    Effect.result,
  );
  if (Result.isFailure(info))
    return Result.fail(
      `Could not read ${relative}: ${info.failure.message} Check its permissions.`,
    );
  if (Option.isNone(info.success)) return Result.succeed(Option.none<string>());
  if (info.success.value.type !== "File")
    return Result.fail(
      `${relative} is not a regular file, so prd init cannot refresh it. Fix it by hand.`,
    );
  return yield* fs.readFile(location).pipe(
    Effect.map((bytes) =>
      Result.succeed(Option.some(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))),
    ),
    Effect.catch((error) =>
      Effect.succeed(
        Result.fail(`Could not read ${relative}: ${error.message} Check its permissions.`),
      ),
    ),
  );
});

const sameLines = Array.makeEquivalence(String.Equivalence);

/**
 * Whether the repo's copies of the skill and the `AGENTS.md` block are the ones the installed prddd
 * ships. A copy that differs, or is missing while the other is there, is a `warn`: prddd still runs
 * with an old skill, and a repo may have chosen `--no-agent-files`.
 */
const agentFilesCheck = Effect.fn("doctor.agentFiles")(function* (root: string) {
  const shipped = yield* shippedAgentFiles.pipe(Effect.result);
  if (Result.isFailure(shipped))
    return check(
      "agent-files",
      "warn",
      `Could not read the skill and block that prddd ships: ${shipped.failure.message} Reinstall prddd.`,
    );
  const skillRead = yield* textIn(root, SKILL_PATH);
  const agentsRead = yield* textIn(root, AGENTS_PATH);
  if (Result.isFailure(skillRead)) return check("agent-files", "warn", skillRead.failure);
  if (Result.isFailure(agentsRead)) return check("agent-files", "warn", agentsRead.failure);
  const skill = skillRead.success;
  const block = Option.flatMap(agentsRead.success, agentBlockOf);
  if (Option.isNone(skill) && Option.isNone(block))
    return check("agent-files", "warn", "not installed. Run prd init to add them.");
  const stale = Array.getSomes([
    Option.exists(skill, (text) => text === shipped.success.skill)
      ? Option.none<string>()
      : Option.some(SKILL_PATH),
    Option.exists(block, (lines) => sameLines(lines, shipped.success.block))
      ? Option.none<string>()
      : Option.some(`the ${AGENTS_PATH} block`),
  ]);
  return Array.match(stale, {
    onEmpty: () =>
      check(
        "agent-files",
        "ok",
        `${SKILL_PATH} and the ${AGENTS_PATH} block match prddd ${CLI_VERSION}`,
      ),
    onNonEmpty: (names) =>
      check(
        "agent-files",
        "warn",
        `${Array.join(names, " and ")} ${Array.length(names) === 1 ? "is" : "are"} out of date for prddd ${CLI_VERSION}. Run prd init to refresh ${Array.length(names) === 1 ? "it" : "them"}.`,
      ),
  });
});

export const doctor = Effect.fn("doctor")(function* (directory = ".", envFailed: boolean = false) {
  const path = yield* Path.Path;
  const git = yield* gitCheck();
  const root = Option.getOrElse(git.root, () => path.resolve(directory));
  const configuration = yield* configCheck(root).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        config: Option.none<PrdddConfig>(),
        result: check("config", "fail", `${error.message} Fix .cairn/config.json.`),
      }),
    ),
  );
  const planner = yield* Option.match(configuration.config, {
    onNone: () =>
      Effect.succeed(
        check("planner", "fail", "Cannot check the planner until .cairn/config.json decodes."),
      ),
    onSome: (config) =>
      envFailed
        ? Effect.succeed(
            check(
              "planner",
              "fail",
              "Cannot load .env. Fix its permissions or contents and run prd doctor again.",
            ),
          )
        : plannerCheck(config),
  });
  const agentFiles = yield* agentFilesCheck(root);
  return [git.result, configuration.result, planner, agentFiles];
});

export const formatChecks = (results: ReadonlyArray<CheckResult>) =>
  Array.join(
    Array.map(
      results,
      ({ level, name, message }) =>
        `${String.padEnd(6)(level)}${String.padEnd(13)(name)}${message}`,
    ),
    "\n",
  );
export const exitCodeOf = (results: ReadonlyArray<CheckResult>) =>
  Array.some(results, (result) => result.level === "fail") ? 1 : 0;
