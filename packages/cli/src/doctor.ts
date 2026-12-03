import { defaultConfig, type Config as PrdddConfig } from "@prddd/contract";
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

import { CliNotFound } from "./cli-model.ts";
import { MainCheckout } from "./main-checkout.ts";
import { plannerGateway, plannerGatewayToken, plannerKeyVariable } from "./models.ts";
import { CAIRN_DIRECTORY, loadConfig } from "./workspace.ts";

export interface CheckResult {
  readonly name: "git" | "config" | "planner";
  readonly ok: boolean;
  readonly message: string;
}

const check = (name: CheckResult["name"], ok: boolean, message: string): CheckResult => ({
  name,
  ok,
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
      result: check("git", false, installed.failure),
    };
  const lookup = yield* checkout.root.pipe(Effect.timeout("5 seconds"), Effect.result);
  if (Result.isFailure(lookup))
    return {
      root: Option.none<string>(),
      result: check(
        "git",
        false,
        Predicate.isTagged("TimeoutError")(lookup.failure)
          ? "git rev-parse timed out after 5 seconds. Run git rev-parse --git-common-dir and check why it hangs."
          : Option.isSome(String.match(NOT_A_REPOSITORY)(lookup.failure.reason))
            ? "Not in a git repository. Run git init, or run prd doctor inside your repo."
            : `git rev-parse failed: ${lookup.failure.reason}. Run git rev-parse --git-common-dir and fix the reported error.`,
      ),
    };
  return {
    root: Option.some(lookup.success),
    result: check("git", true, `${installed.success}, in ${lookup.success}`),
  };
});

const configCheck = Effect.fn("doctor.config")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, CAIRN_DIRECTORY);
  if (!(yield* fs.exists(directory)))
    return {
      config: Option.some(defaultConfig),
      result: check("config", false, `No .cairn directory in ${root}. Run prd init.`),
    };
  if ((yield* fs.stat(directory)).type !== "Directory")
    return {
      config: Option.none<PrdddConfig>(),
      result: check(
        "config",
        false,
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
      true,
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

const plannerCheck = Effect.fn("doctor.planner")(function* (config: PrdddConfig) {
  const planner = config.planner;
  if (planner.source === "cli") {
    const installed = yield* version(planner.cli, new CliNotFound({ cli: planner.cli }).message);
    return Result.match(installed, {
      onFailure: (reason) => check("planner", false, reason),
      onSuccess: (output) => check("planner", true, `${output} is on PATH`),
    });
  }
  // Through a gateway that holds the key or bills the call itself, no provider key is read.
  const key = plannerKeyVariable(config);
  const present = yield* Effect.transposeOption(Option.map(key, hasSecret));
  // An openai-compatible endpoint may need no key, unless a provider-key gateway sends it.
  const keyRequired =
    planner.provider !== "openai-compatible" || Option.isSome(plannerGateway(config));
  if (Option.exists(present, (set) => !set) && keyRequired)
    return check(
      "planner",
      false,
      `${Option.getOrElse(key, () => "")} is not set. Set it in the environment, or name another variable in planner.keyEnv in .cairn/config.json.`,
    );
  const token = plannerGatewayToken(config);
  if (Option.isSome(token) && !(yield* hasSecret(token.value.variable)))
    return check(
      "planner",
      false,
      `${token.value.variable} is not set. Set it in the environment, or remove ${token.value.field} from .cairn/config.json.`,
    );
  return check(
    "planner",
    true,
    Option.match(key, {
      onNone: () => "no provider key needed: the gateway holds or pays for it",
      onSome: (variable) =>
        Option.exists(present, (set) => set)
          ? `${variable} is set`
          : "no key needed for openai-compatible",
    }),
  );
});

export const doctor = Effect.fn("doctor")(function* (directory = ".", envFailed: boolean = false) {
  const path = yield* Path.Path;
  const git = yield* gitCheck();
  const root = Option.getOrElse(git.root, () => path.resolve(directory));
  const configuration = yield* configCheck(root).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        config: Option.none<PrdddConfig>(),
        result: check("config", false, `${error.message} Fix .cairn/config.json.`),
      }),
    ),
  );
  const planner = yield* Option.match(configuration.config, {
    onNone: () =>
      Effect.succeed(
        check("planner", false, "Cannot check the planner until .cairn/config.json decodes."),
      ),
    onSome: (config) =>
      envFailed
        ? Effect.succeed(
            check(
              "planner",
              false,
              "Cannot load .env. Fix its permissions or contents and run prd doctor again.",
            ),
          )
        : plannerCheck(config),
  });
  return [git.result, configuration.result, planner];
});

export const formatChecks = (results: ReadonlyArray<CheckResult>) =>
  Array.join(
    Array.map(
      results,
      ({ ok, name, message }) =>
        `${String.padEnd(6)(ok ? "ok" : "fail")}${String.padEnd(9)(name)}${message}`,
    ),
    "\n",
  );
export const exitCodeOf = (results: ReadonlyArray<CheckResult>) =>
  Array.every(results, (result) => result.ok) ? 0 : 1;
