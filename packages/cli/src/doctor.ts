import { defaultConfig, type Config as CairnConfig } from "@prddd/contract";
import {
  Array,
  Config,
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
import { DEFAULT_KEY_VARIABLES } from "./models.ts";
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

const version = Effect.fn("doctor.version")(function* (command: string) {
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
      return code === 0 ? Option.some(String.trim(output)) : Option.none<string>();
    }),
  ).pipe(Effect.timeout("5 seconds"));
});

const gitCheck = Effect.fn("doctor.git")(function* () {
  const checkout = yield* MainCheckout;
  const installed = yield* version("git").pipe(Effect.option, Effect.map(Option.flatten));
  if (Option.isNone(installed))
    return {
      root: Option.none<string>(),
      result: check("git", false, "git was not found on PATH. Install git."),
    };
  const root = yield* checkout.root.pipe(Effect.timeout("5 seconds"), Effect.option);
  return {
    root,
    result: Option.match(root, {
      onNone: () =>
        check(
          "git",
          false,
          "Not in a git repository. Run git init, or run prd doctor inside your repo.",
        ),
      onSome: (dir) => check("git", true, `${installed.value}, in ${dir}`),
    }),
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
      config: Option.none<CairnConfig>(),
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

const plannerCheck = Effect.fn("doctor.planner")(function* ({ planner }: CairnConfig) {
  if (planner.source === "cli") {
    const installed = yield* version(planner.cli).pipe(Effect.option, Effect.map(Option.flatten));
    return Option.match(installed, {
      onNone: () => check("planner", false, new CliNotFound({ cli: planner.cli }).message),
      onSome: (output) => check("planner", true, `${output} is on PATH`),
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
      false,
      `${variable} is not set. Set it in the environment, or name another variable in planner.keyEnv in .cairn/config.json.`,
    );
  if (
    Predicate.isNotUndefined(planner.gatewayTokenEnv) &&
    !(yield* hasSecret(planner.gatewayTokenEnv))
  )
    return check(
      "planner",
      false,
      `${planner.gatewayTokenEnv} is not set. Set it in the environment, or remove planner.gatewayTokenEnv from .cairn/config.json.`,
    );
  return check(
    "planner",
    true,
    present ? `${variable} is set` : "no key needed for openai-compatible",
  );
});

export const doctor = Effect.fn("doctor")(function* (directory = ".") {
  const path = yield* Path.Path;
  const git = yield* gitCheck();
  const root = Option.getOrElse(git.root, () => path.resolve(directory));
  const configuration = yield* configCheck(root).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        config: Option.none<CairnConfig>(),
        result: check("config", false, `${error.message} Fix .cairn/config.json.`),
      }),
    ),
  );
  const planner = yield* Option.match(configuration.config, {
    onNone: () =>
      Effect.succeed(
        check("planner", false, "Cannot check the planner until .cairn/config.json decodes."),
      ),
    onSome: plannerCheck,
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
