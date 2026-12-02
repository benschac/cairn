import { defaultConfig, operations } from "@prddd/contract";
import { Array, Effect, FileSystem, Path, Runtime, Schema, String, Struct } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { agentFilesOf, shippedAgentFiles } from "../agent-files.ts";
import { MainCheckout } from "../main-checkout.ts";
import { WriteLog, writeFileAtomic } from "../write-log.ts";
import { checkedEntry } from "./paths.ts";
import { fileFailure, notRegularFile } from "./io.ts";

export const CAIRN_DIRECTORY = ".cairn";
export const IGNORED_LINE = ".cairn/cairn.db";
/** The part of the config `prd init` writes out, pretty-printed. */
const InitConfigJson = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), humanPaths: Schema.Array(Schema.String) }),
  { space: 2 },
);

/**
 * The config `prd init` writes: the version and the default `humanPaths`, listed so a project
 * sees them and edits them for its own stack (`spec.cli`). Every other field decodes to its default.
 */
export const DEFAULT_CONFIG = `${Schema.encodeSync(InitConfigJson)({
  version: 1,
  humanPaths: defaultConfig.humanPaths,
})}\n`;

/** `.cairn/` is already there, so init changed nothing. */
export class AlreadyInitialized extends Schema.TaggedError<
  AlreadyInitialized,
  { readonly brand: unique symbol }
>()("AlreadyInitialized", { directory: Schema.String }) {
  override readonly [Runtime.errorReported] = false;
  operationError() {
    return { code: "already-initialized", hint: "Use the existing workspace.", field: null };
  }
  override get message() {
    return `${this.directory} already exists; prd init does not overwrite it`;
  }
}

/** `AGENTS.md` has a `cairn:agents` marker without its pair, so init left it alone. */
class AgentBlockInvalid extends Schema.TaggedError<AgentBlockInvalid>()("AgentBlockInvalid", {
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
  operationError() {
    return {
      code: "invalid-agent-block",
      hint: "Fix the cairn:agents markers in AGENTS.md, then run prd init again.",
      field: null,
    };
  }
}

/**
 * `existing` with the line added, or unchanged when it already has the line. Git ignores a
 * pattern's trailing spaces but keeps its leading ones, so an indented line does not count.
 */
export const withIgnoredLine = (existing: string): string =>
  Array.some(String.split("\n")(existing), (line) => String.trimEnd(line) === IGNORED_LINE)
    ? existing
    : `${existing}${String.isEmpty(existing) || String.endsWith("\n")(existing) ? "" : "\n"}${IGNORED_LINE}\n`;

/**
 * Creates `.cairn/` in the main checkout and ignores its database. Refuses, changing nothing, when `.cairn/` exists.
 *
 * The new `.cairn/` is built whole in a staging directory in the repository root and renamed into place, so a
 * failed or interrupted init leaves no `.cairn/` behind for the next init to refuse. A rename onto a directory
 * that is not empty fails (`ENOTEMPTY`, which the platform reports as `Unknown`) but one onto an empty
 * directory replaces it, so the check up front stays, and a rename that fails because `.cairn/` appeared since
 * is reported as `AlreadyInitialized`. `.gitignore` is written after the rename, by the init that made `.cairn/`.
 */
export const initialize = Effect.fn("initialize")(function* <R>(
  write: (file: string, contents: string) => Effect.Effect<unknown, PlatformError, R>,
  publish: (
    draft: string,
    files: ReadonlyArray<string>,
    rename: Effect.Effect<void, PlatformError>,
  ) => Effect.Effect<void, PlatformError, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const directory = path.join(root, CAIRN_DIRECTORY);
  yield* fs.exists(directory).pipe(
    Effect.filterOrFail(
      (taken) => !taken,
      () => new AlreadyInitialized({ directory }),
    ),
  );
  const templatePath = yield* path
    .fromFileUrl(new URL("../templates/prd.md", import.meta.url))
    .pipe(Effect.orDie);
  const template = yield* fs.readFileString(templatePath);
  const gitignore = path.join(root, ".gitignore");
  const gitignoreText = fs
    .exists(gitignore)
    .pipe(
      Effect.flatMap((present) => (present ? fs.readFileString(gitignore) : Effect.succeed(""))),
    );
  // A .gitignore init cannot read fails it here, before .cairn/ exists for the next init to refuse.
  yield* gitignoreText;
  const created = [".cairn/prd.md", ".cairn/events.jsonl", ".cairn/config.json"];
  yield* Effect.scoped(
    Effect.gen(function* () {
      const staging = yield* fs.makeTempDirectoryScoped({ directory: root, prefix: ".init-" });
      const draft = path.join(staging, CAIRN_DIRECTORY);
      yield* fs.makeDirectory(draft);
      yield* fs.writeFileString(path.join(draft, "prd.md"), template);
      yield* fs.writeFileString(path.join(draft, "events.jsonl"), "");
      yield* fs.writeFileString(path.join(draft, "config.json"), DEFAULT_CONFIG);
      yield* publish(draft, created, fs.rename(draft, directory)).pipe(
        Effect.catchTag("PlatformError", (error) =>
          fs.exists(directory).pipe(
            Effect.filterOrFail(
              (taken) => !taken,
              () => new AlreadyInitialized({ directory }),
            ),
            Effect.andThen(Effect.fail(error)),
          ),
        ),
      );
    }),
  );
  // Only the init whose rename won touches .gitignore, so one that lost a race leaves it as the winner left it.
  // It is read again, so an edit made since the check above is kept.
  const existing = yield* gitignoreText;
  const ignored = withIgnoredLine(existing);
  if (ignored !== existing) yield* write(gitignore, ignored);
  return { created: ignored === existing ? created : Array.append(created, ".gitignore") };
});

/** Creates `.cairn/` and ignores its database, or refuses when `.cairn/` is already there. */
const createWorkspace = Effect.fn("initOperation.createWorkspace")(function* () {
  const log = yield* WriteLog;
  yield* checkedEntry(log.root, ".gitignore", "File").pipe(
    Effect.mapError(fileFailure),
    Effect.catchDefect(() => Effect.fail(notRegularFile(".gitignore"))),
  );
  return yield* initialize(writeFileAtomic, log.bootstrap).pipe(
    Effect.catchTag("PlatformError", (error) => Effect.fail(fileFailure(error))),
  );
});

/** The skill and the `AGENTS.md` block of the installed prddd, written into the checkout. */
const installAgentFiles = Effect.fn("initOperation.installAgentFiles")(function* () {
  const log = yield* WriteLog;
  const shipped = yield* shippedAgentFiles.pipe(Effect.mapError(fileFailure));
  return yield* agentFilesOf(log.root, shipped).pipe(
    Effect.catchTag("AgentBlockBroken", (error) =>
      Effect.fail(new AgentBlockInvalid({ detail: error.message })),
    ),
  );
});

/**
 * Creates `.cairn/` in a checkout without one, then, with `agentFiles`, writes the two agent files after
 * the rename, so an init that loses a race writes neither. In a checkout that has `.cairn/`, init with
 * `agentFiles` refreshes only those files and leaves `.cairn/` and `.gitignore` alone; without
 * `agentFiles` it fails with `AlreadyInitialized`.
 */
const run = Effect.fn("initOperation")(function* (input: { readonly agentFiles: boolean }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const log = yield* WriteLog;
  const initialized = yield* fs
    .exists(path.join(log.root, CAIRN_DIRECTORY))
    .pipe(Effect.mapError(fileFailure));
  const created = initialized && input.agentFiles ? [] : (yield* createWorkspace()).created;
  const agentFiles = input.agentFiles ? yield* installAgentFiles() : [];
  return { created, agentFiles };
});
export const initOperation = Struct.assign(operations.init, { run });
