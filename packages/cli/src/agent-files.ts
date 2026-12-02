import { withAgentBlock } from "@prddd/core/agent-block";
import { Array, Effect, FileSystem, Option, Path, Result, String, pipe } from "effect";
import { checkedEntry } from "./operations/paths.ts";
import { fileFailure, fileProblem } from "./operations/io.ts";
import { writeFileAtomic } from "./write-log.ts";

/** Where a repo keeps the skill, which is how Claude Code finds a project skill. */
export const SKILL_PATH = ".claude/skills/cairn/SKILL.md";
/** The file the block goes in. */
export const AGENTS_PATH = "AGENTS.md";

/** What the installed prddd ships for a repo's agents. */
export interface ShippedAgentFiles {
  /** The text of `skill/cairn/SKILL.md`, written whole. */
  readonly skill: string;
  /** The lines of `skill/agents-block.md`, which go between the markers in `AGENTS.md`. */
  readonly block: ReadonlyArray<string>;
}

/** What `agentFilesOf` did to one file. */
export interface AgentFileChange {
  readonly path: string;
  readonly change: "created" | "updated" | "unchanged";
}

/** The lines of a shipped block file, without line endings or the newline that ends the file. */
export const blockLinesOf = (text: string): ReadonlyArray<string> =>
  pipe(text, String.trimEnd, String.split(/\r?\n/u));

/** The skill and the block of the installed prddd, read from the package directory next to `src/`. */
export const shippedAgentFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const read = (name: string) =>
    path.fromFileUrl(new URL(`../skill/${name}`, import.meta.url)).pipe(
      Effect.orDie,
      Effect.flatMap((location) => fs.readFileString(location)),
    );
  const skill = yield* read("cairn/SKILL.md");
  const block = yield* read("agents-block.md");
  return { skill, block: blockLinesOf(block) } satisfies ShippedAgentFiles;
});

/**
 * Where `relative` is written: itself, or, when `follow` is set, what a symbolic link there resolves to
 * inside `root`. A link that is not followed, or that leads outside `root` or into the workspace
 * (`.cairn/`, `.gitignore`, `.git/`), is refused with `file-error`.
 */
const targetOf = Effect.fn("agentFiles.targetOf")(function* (
  root: string,
  relative: string,
  follow: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const info = yield* fs.lstat(path.join(root, relative)).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    Effect.mapError(fileFailure),
  );
  if (!Option.exists(info, (found) => found.type === "SymbolicLink")) return relative;
  const refused = fileProblem(
    follow
      ? `${relative} is a symbolic link that does not resolve to a file in the repository outside .cairn/, so prd init did not write to it`
      : `${relative} is a symbolic link, so prd init did not write to it`,
  );
  if (!follow) return yield* refused;
  const resolved = yield* Effect.zip(
    fs.realPath(root),
    fs.realPath(path.join(root, relative)),
  ).pipe(Effect.mapError(() => refused));
  const inside = path.relative(resolved[0], resolved[1]);
  const away =
    path.isAbsolute(inside) ||
    inside === ".." ||
    String.startsWith(`..${path.sep}`)(inside) ||
    inside === ".gitignore" ||
    String.startsWith(`.git${path.sep}`)(inside) ||
    String.startsWith(`.cairn${path.sep}`)(inside);
  return away ? yield* refused : inside;
});

/**
 * The text of `bytes`, keeping a leading byte order mark, which `readFileString` drops. Bytes that
 * are not UTF-8 are refused, since writing them back as text would change them.
 */
const textOf = (relative: string, bytes: Uint8Array) =>
  Effect.try({
    try: () => new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(bytes),
    catch: () => fileProblem(`${relative} is not UTF-8 text, so prd init did not write to it`),
  });

/** One file to write: where, what it holds now and what it should hold. */
interface PlannedFile {
  readonly path: string;
  readonly target: string;
  readonly text: string;
  readonly change: AgentFileChange["change"];
}

/**
 * What `relative` should hold, from what it holds now, checked so that writing it cannot be refused:
 * its directories and the file are regular entries inside the checkout.
 */
const plannedFile = Effect.fn("agentFiles.plannedFile")(function* <E>(
  root: string,
  relative: string,
  follow: boolean,
  contentOf: (existing: Option.Option<string>) => Result.Result<string, E>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = yield* targetOf(root, relative, follow);
  const directory = path.dirname(target);
  yield* Effect.all([
    directory === "." ? Effect.void : checkedEntry(root, directory, "Directory"),
    checkedEntry(root, target, "File"),
  ]).pipe(
    Effect.catchDefect(() =>
      Effect.fail(fileProblem(`${target} or a directory above it is not a regular entry`)),
    ),
  );
  const bytes = yield* fs.readFile(path.join(root, target)).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    Effect.mapError(fileFailure),
  );
  const existing = yield* Option.match(bytes, {
    onNone: () => Effect.succeed(Option.none<string>()),
    onSome: (found) => Effect.asSome(textOf(target, found)),
  });
  const text = yield* Effect.fromResult(contentOf(existing));
  return {
    path: relative,
    target,
    text,
    change: Option.match(existing, {
      onNone: () => "created" as const,
      onSome: (before) => (before === text ? ("unchanged" as const) : ("updated" as const)),
    }),
  } satisfies PlannedFile;
});

/**
 * Writes `.claude/skills/cairn/SKILL.md` and the block in `AGENTS.md` from `shipped`, and returns what
 * happened to each. Only a file whose bytes would change is written, through the operation's `WriteLog`.
 * The skill is written whole; `AGENTS.md` keeps every byte outside the block. Both are checked before
 * either is written, so a file that is refused, or an `AGENTS.md` with a broken marker
 * (`AgentBlockBroken`), leaves the repository as it was. A symbolic link is written through when it
 * points at a file inside `root` and refused with `file-error` otherwise.
 */
export const agentFilesOf = Effect.fn("agentFilesOf")(function* (
  root: string,
  shipped: ShippedAgentFiles,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skill = yield* plannedFile(root, SKILL_PATH, false, () => Result.succeed(shipped.skill));
  const agents = yield* plannedFile(root, AGENTS_PATH, true, (existing) =>
    withAgentBlock(
      Option.getOrElse(existing, () => ""),
      shipped.block,
    ),
  );
  // One file reached by both names would be planned twice from the same bytes, and the second write
  // would undo the first.
  if (skill.target === agents.target)
    return yield* fileProblem(
      `${AGENTS_PATH} resolves to ${SKILL_PATH}, so prd init did not write to it`,
    );
  const files: ReadonlyArray<PlannedFile> = [skill, agents];
  yield* Effect.forEach(
    Array.filter(files, (file) => file.change !== "unchanged"),
    (file) =>
      fs
        .makeDirectory(path.dirname(path.join(root, file.target)), { recursive: true })
        .pipe(
          Effect.mapError(fileFailure),
          Effect.andThen(
            writeFileAtomic(file.target, file.text).pipe(Effect.mapError(fileFailure)),
          ),
        ),
    { discard: true },
  );
  return Array.map(files, ({ change, path: shown }): AgentFileChange => ({ path: shown, change }));
});
