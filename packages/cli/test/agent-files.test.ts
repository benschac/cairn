import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { AgentBlockBroken, agentBlockOf } from "@prddd/core/agent-block";
import {
  Array,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Predicate,
  Record,
  Ref,
  Scope,
  Schema,
  String,
  pipe,
} from "effect";

import {
  AGENTS_PATH,
  SKILL_PATH,
  agentFilesOf,
  blockLinesOf,
  shippedAgentFiles,
} from "../src/agent-files.ts";
import { WriteLog } from "../src/write-log.ts";

const fixture = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const location = yield* path.fromFileUrl(
      new URL(`./fixtures/agent-files/${name}`, import.meta.url),
    );
    return yield* fs.readFileString(location);
  });

/** A `WriteLog` that publishes at once and remembers each file it was asked to replace. */
const recordingLog = (root: string, changed: Ref.Ref<ReadonlyArray<string>>) =>
  WriteLog.of({
    root,
    changed,
    bootstrap: (_draft, _files, rename) => rename,
    reserve: () => Effect.void,
    staged: () => Effect.void,
    publish: (file, _device, _inode, rename) =>
      rename.pipe(Effect.andThen(Ref.update(changed, (files) => Array.append(files, file)))),
  });

/** Runs `body` in a new temporary directory standing for a repository. */
const inRepo = <A, E>(
  body: (
    root: string,
    changed: Ref.Ref<ReadonlyArray<string>>,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope | WriteLog>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const changed = yield* Ref.make<ReadonlyArray<string>>([]);
    return yield* body(root, changed).pipe(
      Effect.provideService(WriteLog, recordingLog(root, changed)),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** `agentFilesOf` with what the installed prddd ships. */
const install = (root: string) =>
  Effect.flatMap(shippedAgentFiles, (shipped) => agentFilesOf(root, shipped));

const put = (root: string, relative: string, contents: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(path.join(root, relative)), { recursive: true });
    yield* fs.writeFileString(path.join(root, relative), contents);
  });

const read = (root: string, relative: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.readFileString(path.join(root, relative));
  });

/** Every file under `root`, relative, with its contents and modification time. */
const snapshot = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const names = yield* fs.readDirectory(root, { recursive: true });
    return yield* Effect.forEach(Array.sort(names, String.Order), (name) =>
      Effect.gen(function* () {
        const info = yield* fs.stat(path.join(root, name));
        return info.type === "File"
          ? {
              name,
              text: yield* fs.readFileString(path.join(root, name)),
              modified: Option.map(info.mtime, (date) => date.getTime()),
            }
          : { name, text: "", modified: Option.none<number>() };
      }),
    );
  });

const Frontmatter = Schema.Struct({
  name: Schema.Literal("cairn"),
  description: Schema.NonEmptyString,
});

/** The `key: value` lines between the first two `---` lines of a skill. */
const frontmatterOf = (skill: string) =>
  pipe(
    String.split("\n")(skill),
    Array.drop(1),
    Array.takeWhile((line) => line !== "---"),
    Array.map((line) => String.split(": ")(line)),
    Array.map(([key, ...rest]) => [key, Array.join(rest, ": ")] as const),
    Record.fromEntries,
  );

it.effect("a new repo gets the shipped skill and an AGENTS.md whose block names it", () =>
  inRepo((root, changed) =>
    Effect.gen(function* () {
      const shipped = yield* shippedAgentFiles;
      const results = yield* agentFilesOf(root, shipped);
      expect(results).toEqual([
        { path: SKILL_PATH, change: "created" },
        { path: AGENTS_PATH, change: "created" },
      ]);
      const skill = yield* read(root, SKILL_PATH);
      expect(skill).toBe(shipped.skill);
      // The directory is named for the skill, which is how Claude Code finds a project skill.
      const path = yield* Path.Path;
      expect(path.basename(path.dirname(SKILL_PATH))).toBe("cairn");
      const front = yield* Schema.decodeUnknownEffect(Frontmatter)(frontmatterOf(skill));
      expect(front.name).toBe("cairn");
      const agents = yield* read(root, AGENTS_PATH);
      const block = agentBlockOf(agents);
      expect(Option.getOrThrow(block)).toEqual(shipped.block);
      expect(Array.some(shipped.block, String.includes(SKILL_PATH))).toBe(true);
      expect(Array.some(shipped.block, String.includes("https://prdtrace.com/docs/agents/"))).toBe(
        true,
      );
      expect(Array.some(shipped.block, String.includes("prd brief <task>"))).toBe(true);
      const seen1 = yield* Ref.get(changed);
      expect(seen1).toEqual([SKILL_PATH, AGENTS_PATH]);
    }),
  ),
);

it.effect(
  "an AGENTS.md with text keeps its bytes and gets the block after one CRLF, and a second run changes nothing",
  () =>
    inRepo((root, changed) =>
      Effect.gen(function* () {
        const text = yield* fixture("agents-crlf.txt");
        // Git may normalise the fixture's line endings, so the CRLF is made here.
        const own = String.replaceAll(/\r?\n/gu, "\r\n")(text);
        yield* put(root, AGENTS_PATH, own);
        const results = yield* install(root);
        expect(results).toEqual([
          { path: SKILL_PATH, change: "created" },
          { path: AGENTS_PATH, change: "updated" },
        ]);
        const agents = yield* read(root, AGENTS_PATH);
        expect(String.startsWith(`${own}\r\n`)(agents)).toBe(true);
        expect(String.includes("\r\n<!-- cairn:agents -->\r\n")(agents)).toBe(true);
        expect(String.includes("\r\n\r\n\r\n<!--")(agents)).toBe(false);
        expect(String.replaceAll("\r\n", "")(agents)).not.toMatch(/[\r\n]/u);
        const before = yield* snapshot(root);
        const logged = yield* Ref.get(changed);
        const again = yield* install(root);
        expect(again).toEqual([
          { path: SKILL_PATH, change: "unchanged" },
          { path: AGENTS_PATH, change: "unchanged" },
        ]);
        const seen2 = yield* snapshot(root);
        expect(seen2).toEqual(before);
        const seen3 = yield* Ref.get(changed);
        expect(seen3).toEqual(logged);
      }),
    ),
);

it.effect("an older skill is brought up to date and .cairn/ is not touched", () =>
  inRepo((root, changed) =>
    Effect.gen(function* () {
      const shipped = yield* shippedAgentFiles;
      yield* put(root, ".cairn/prd.md", "# A PRD\n");
      yield* put(root, ".cairn/config.json", '{"version":1}\n');
      yield* install(root);
      const old = yield* fixture("old-skill/SKILL.md");
      expect(old).not.toBe(shipped.skill);
      yield* put(root, SKILL_PATH, old);
      const before = yield* snapshot(root);
      yield* Ref.set(changed, []);
      const results = yield* install(root);
      expect(results).toEqual([
        { path: SKILL_PATH, change: "updated" },
        { path: AGENTS_PATH, change: "unchanged" },
      ]);
      const seen4 = yield* read(root, SKILL_PATH);
      expect(seen4).toBe(shipped.skill);
      const seen5 = yield* Ref.get(changed);
      expect(seen5).toEqual([SKILL_PATH]);
      const after = yield* snapshot(root);
      expect(Array.filter(after, ({ name }) => String.startsWith(".cairn")(name))).toEqual(
        Array.filter(before, ({ name }) => String.startsWith(".cairn")(name)),
      );
      expect(Array.filter(after, ({ name }) => name === AGENTS_PATH)).toEqual(
        Array.filter(before, ({ name }) => name === AGENTS_PATH),
      );
    }),
  ),
);

it.effect("a repo's edit to the skill is replaced", () =>
  inRepo((root) =>
    Effect.gen(function* () {
      yield* put(root, SKILL_PATH, "my own skill\n");
      const results = yield* install(root);
      expect(Array.map(results, ({ change }) => change)).toEqual(["updated", "created"]);
      const seen6 = yield* read(root, SKILL_PATH);
      expect(seen6).toBe((yield* shippedAgentFiles).skill);
    }),
  ),
);

const Line = Schema.String.check(Schema.isPattern(/^[^\r\n`~<]*$/u));
const Lines = Schema.Array(Line).check(Schema.isMaxLength(6));

it.effect.prop(
  "an AGENTS.md of any text keeps its bytes before the block and a second run changes nothing",
  [Lines, Schema.Boolean],
  ([lines, trailing]) =>
    inRepo((root) =>
      Effect.gen(function* () {
        const own = trailing ? `${Array.join(lines, "\n")}\n` : Array.join(lines, "\n");
        yield* put(root, AGENTS_PATH, own);
        yield* install(root);
        const first = yield* read(root, AGENTS_PATH);
        expect(String.startsWith(own)(first)).toBe(true);
        const again = yield* install(root);
        expect(Array.map(again, ({ change }) => change)).toEqual(["unchanged", "unchanged"]);
        const seen7 = yield* read(root, AGENTS_PATH);
        expect(seen7).toBe(first);
      }),
    ),
);

it.effect(
  "a link from AGENTS.md to a file in the repo stays, and the block goes in its target",
  () =>
    inRepo((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* put(root, "CLAUDE.md", "# Claude\n");
        yield* fs.symlink("CLAUDE.md", path.join(root, AGENTS_PATH));
        yield* install(root);
        const seen8 = yield* fs.readLink(path.join(root, AGENTS_PATH));
        expect(seen8).toBe("CLAUDE.md");
        const target = yield* read(root, "CLAUDE.md");
        expect(String.startsWith("# Claude\n")(target)).toBe(true);
        expect(Option.isSome(agentBlockOf(target))).toBe(true);
      }),
    ),
);

it.effect(
  "a link to a file outside the repo fails with file-error and leaves the target alone",
  () =>
    inRepo((root, changed) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const outside = yield* fs.makeTempDirectoryScoped();
        yield* put(outside, "elsewhere.md", "not yours\n");
        yield* fs.symlink(path.join(outside, "elsewhere.md"), path.join(root, AGENTS_PATH));
        const error = yield* Effect.flip(install(root));
        expect(Predicate.isTagged(error, "OperationFileError")).toBe(true);
        const code = Predicate.isTagged(error, "OperationFileError")
          ? error.operationError().code
          : "";
        expect(code).toBe("file-error");
        expect(error.message).toContain(AGENTS_PATH);
        const seen9 = yield* read(outside, "elsewhere.md");
        expect(seen9).toBe("not yours\n");
        // The skill is not written either: the run refuses before it writes anything.
        const seen10 = yield* fs.exists(path.join(root, SKILL_PATH));
        expect(seen10).toBe(false);
        const seen11 = yield* Ref.get(changed);
        expect(seen11).toEqual([]);
      }),
    ),
);

it.effect(
  "a link that does not resolve fails and a link to the skill outside the repo is refused",
  () =>
    inRepo((root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.symlink("missing.md", path.join(root, AGENTS_PATH));
        const dangling = yield* Effect.exit(install(root));
        expect(Exit.isFailure(dangling)).toBe(true);
        yield* fs.remove(path.join(root, AGENTS_PATH));
        const outside = yield* fs.makeTempDirectoryScoped();
        yield* put(outside, "skill.md", "outside skill\n");
        yield* fs.makeDirectory(path.join(root, ".claude/skills/cairn"), { recursive: true });
        yield* fs.symlink(path.join(outside, "skill.md"), path.join(root, SKILL_PATH));
        const linked = yield* Effect.exit(install(root));
        expect(Exit.isFailure(linked)).toBe(true);
        const seen12 = yield* read(outside, "skill.md");
        expect(seen12).toBe("outside skill\n");
        const seen13 = yield* fs.exists(path.join(root, AGENTS_PATH));
        expect(seen13).toBe(false);
      }),
    ),
);

it.effect(
  "an AGENTS.md with only the opening marker fails naming its line and changes nothing",
  () =>
    inRepo((root) =>
      Effect.gen(function* () {
        yield* put(root, AGENTS_PATH, "# Notes\n\n<!-- cairn:agents -->\nhalf a block\n");
        const before = yield* snapshot(root);
        const error = yield* Effect.flip(install(root));
        expect(error).toBeInstanceOf(AgentBlockBroken);
        expect(error).toMatchObject({ line: 3 });
        const seen14 = yield* snapshot(root);
        expect(seen14).toEqual(before);
      }),
    ),
);

it.effect("the shipped block is short, has no markers and ends no line twice", () =>
  Effect.gen(function* () {
    const shipped = yield* shippedAgentFiles;
    expect(Array.isReadonlyArrayNonEmpty(shipped.block)).toBe(true);
    expect(shipped.block.length).toBeLessThanOrEqual(8);
    expect(Array.some(shipped.block, String.includes("cairn:agents"))).toBe(false);
    expect(Array.some(shipped.block, String.includes("\r"))).toBe(false);
    expect(blockLinesOf("a\r\nb\r\n")).toEqual(["a", "b"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "a link to a file inside the repo is refused for the skill, and so is one into .cairn/ or to the skill",
  () =>
    inRepo((root, changed) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* put(root, "shared/skill.md", "my skill\n");
        yield* put(root, ".cairn/config.json", '{"version":1}\n');
        yield* fs.makeDirectory(path.join(root, ".claude/skills/cairn"), { recursive: true });
        yield* fs.symlink(path.join(root, "shared/skill.md"), path.join(root, SKILL_PATH));
        const skillLink = yield* Effect.exit(install(root));
        expect(Exit.isFailure(skillLink)).toBe(true);
        yield* fs.remove(path.join(root, SKILL_PATH));
        yield* fs.symlink(".cairn/config.json", path.join(root, AGENTS_PATH));
        const workspaceLink = yield* Effect.exit(install(root));
        expect(Exit.isFailure(workspaceLink)).toBe(true);
        yield* fs.remove(path.join(root, AGENTS_PATH));
        yield* put(root, SKILL_PATH, "my own skill\n");
        yield* fs.symlink(".claude/skills/cairn/SKILL.md", path.join(root, AGENTS_PATH));
        const sameFile = yield* Effect.exit(install(root));
        expect(Exit.isFailure(sameFile)).toBe(true);
        const seen = yield* Effect.all([
          read(root, "shared/skill.md"),
          read(root, ".cairn/config.json"),
          read(root, SKILL_PATH),
        ]);
        expect(seen).toEqual(["my skill\n", '{"version":1}\n', "my own skill\n"]);
        const logged = yield* Ref.get(changed);
        expect(logged).toEqual([]);
      }),
    ),
);

it.effect("a byte order mark at the start of AGENTS.md is kept", () =>
  inRepo((root) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFile(
        path.join(root, AGENTS_PATH),
        Uint8Array.from(
          Array.prependAll(new TextEncoder().encode("# Notes\n"), [0xef, 0xbb, 0xbf]),
        ),
      );
      yield* install(root);
      const bytes = yield* fs.readFile(path.join(root, AGENTS_PATH));
      expect(Array.take(Array.fromIterable(bytes), 3)).toEqual([0xef, 0xbb, 0xbf]);
      const again = yield* install(root);
      expect(Array.map(again, ({ change }) => change)).toEqual(["unchanged", "unchanged"]);
    }),
  ),
);

it.effect("an AGENTS.md that is not UTF-8 is refused and a link into .git/ is refused", () =>
  inRepo((root) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const latin = Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
      yield* fs.writeFile(path.join(root, AGENTS_PATH), latin);
      const notText = yield* Effect.exit(install(root));
      expect(Exit.isFailure(notText)).toBe(true);
      const kept = yield* fs.readFile(path.join(root, AGENTS_PATH));
      expect(Array.fromIterable(kept)).toEqual(Array.fromIterable(latin));
      yield* fs.remove(path.join(root, AGENTS_PATH));
      yield* put(root, ".git/config", "[core]\n");
      yield* fs.symlink(".git/config", path.join(root, AGENTS_PATH));
      const gitLink = yield* Effect.exit(install(root));
      expect(Exit.isFailure(gitLink)).toBe(true);
      const config = yield* read(root, ".git/config");
      expect(config).toBe("[core]\n");
    }),
  ),
);
