import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  PlatformError,
  Predicate,
  Schema,
  String,
  Struct,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SqlClient, SqlSchema } from "effect/sql";
import { TestClock, TestConsole } from "effect/testing";

import { ConfigJson, defaultConfig } from "@prddd/contract";
import { AGENTS_OPEN, agentBlockOf } from "@prddd/core/agent-block";

import {
  AlreadyInitialized,
  DEFAULT_CONFIG,
  IGNORED_LINE,
  init,
  withIgnoredLine,
} from "../src/commands/init.ts";
import { AGENTS_PATH, SKILL_PATH, shippedAgentFiles } from "../src/agent-files.ts";
import { MainCheckout, NotARepository } from "../src/main-checkout.ts";
import { initOperation } from "../src/operations/init.ts";
import { runOperation } from "../src/operations/run.ts";
import { sqliteClient } from "../src/trace-store.ts";
import { cliLeg, sandbox, withPlatform } from "./equivalence.ts";

const directoryOf = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped();
});

const rootOf = Effect.gen(function* () {
  return yield* (yield* MainCheckout).root;
});

const initIn = (root: string) => init().pipe(Effect.provide(MainCheckout.fixed(root)));

const templateText = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const location = yield* path.fromFileUrl(new URL("../src/templates/prd.md", import.meta.url));
  return yield* fs.readFileString(location);
});

/** Every file under `root`, relative, with its contents. */
const snapshot = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const names = yield* fs.readDirectory(root, { recursive: true });
    return yield* Effect.forEach(Array.sort(names, String.Order), (name) =>
      fs.stat(path.join(root, name)).pipe(
        Effect.flatMap((info) =>
          info.type === "File"
            ? fs.readFileString(path.join(root, name))
            : Effect.succeed("<directory>"),
        ),
        Effect.map((content) => [name, content] as const),
      ),
    );
  });

const git = Effect.fn("git")(function* (directory: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const identity = Array.appendAll(
    ["-c", "user.name=Test", "-c", "user.email=test@example.com"],
    args,
  );
  return yield* spawner.string(ChildProcess.make("git", identity, { cwd: directory }));
});

it.effect("init in an empty repository creates exactly the cairn files", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* directoryOf;
      const template = yield* templateText;
      yield* initIn(root);
      const files = yield* snapshot(root);
      expect(files).toEqual([
        [".cairn", "<directory>"],
        [".cairn/config.json", DEFAULT_CONFIG],
        [".cairn/events.jsonl", ""],
        [".cairn/prd.md", template],
        [".gitignore", `${IGNORED_LINE}\n`],
      ]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("the PRD template has an ID on every heading", () =>
  Effect.gen(function* () {
    const template = yield* templateText;
    const headings = Array.filter(String.split("\n")(template), String.startsWith("#"));
    expect(Array.isReadonlyArrayNonEmpty(headings)).toBe(true);
    expect(Array.every(headings, (line) => /\{#prd\.[a-z0-9.-]+\}$/u.test(line))).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "the default config lists the version and the default humanPaths, pretty-printed with a newline",
  () =>
    Effect.gen(function* () {
      expect(DEFAULT_CONFIG).toBe(
        '{\n  "version": 1,\n  "humanPaths": [\n    "**/migrations/**",\n    "**/migrate/**",\n    "**/auth/**",\n    "**/payments/**",\n    "infra/**",\n    ".github/workflows/**"\n  ]\n}\n',
      );
      const decoded = yield* Schema.decodeEffect(ConfigJson)(DEFAULT_CONFIG);
      expect(decoded).toEqual(defaultConfig);
    }),
);

const ignoredLines = (text: string) =>
  Array.length(
    Array.filter(String.split("\n")(text), (line) => String.trimEnd(line) === IGNORED_LINE),
  );

// The ignore line is added once, to whatever .gitignore holds, and what was there stays.
it.prop(
  "withIgnoredLine keeps the old text and lists the database once",
  [Schema.String],
  ([existing]) => {
    const after = withIgnoredLine(existing);
    expect(String.startsWith(existing)(after)).toBe(true);
    expect(ignoredLines(after)).toBe(ignoredLines(existing) === 0 ? 1 : ignoredLines(existing));
    expect(withIgnoredLine(after)).toBe(after);
  },
);

it.prop(
  "withIgnoredLine leaves a file that already lists the database as it is",
  [Schema.String, Schema.String],
  ([head, tail]) => {
    const existing = `${head}\n${IGNORED_LINE}  \n${tail}`;
    expect(withIgnoredLine(existing)).toBe(existing);
  },
);

const gitignoreAfterInit = (before: Option.Option<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* directoryOf;
      if (Option.isSome(before)) {
        yield* fs.writeFileString(path.join(root, ".gitignore"), before.value);
      }
      yield* initIn(root);
      return yield* fs.readFileString(path.join(root, ".gitignore"));
    }),
  ).pipe(Effect.provide(NodeServices.layer));

it.effect(
  "init creates a missing .gitignore, appends to one without the line, keeps one with it",
  () =>
    Effect.gen(function* () {
      const created = yield* gitignoreAfterInit(Option.none());
      const appended = yield* gitignoreAfterInit(Option.some("node_modules"));
      const appendedAfterNewline = yield* gitignoreAfterInit(Option.some("dist/\n"));
      const listed = `dist/\n${IGNORED_LINE}\nout/\n`;
      const kept = yield* gitignoreAfterInit(Option.some(listed));
      expect(created).toBe(`${IGNORED_LINE}\n`);
      expect(appended).toBe(`node_modules\n${IGNORED_LINE}\n`);
      expect(appendedAfterNewline).toBe(`dist/\n${IGNORED_LINE}\n`);
      expect(kept).toBe(listed);
      // Leading spaces are part of a git pattern, so an indented line ignores nothing.
      const indented = yield* gitignoreAfterInit(Option.some(`  ${IGNORED_LINE}\n`));
      expect(indented).toBe(`  ${IGNORED_LINE}\n${IGNORED_LINE}\n`);
    }),
);

it.effect("init refuses an existing .cairn/, changes nothing and fails with a typed error", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* directoryOf;
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      yield* fs.writeFileString(path.join(root, ".cairn", "prd.md"), "mine\n");
      yield* fs.writeFileString(path.join(root, ".gitignore"), "node_modules\n");
      const before = yield* snapshot(root);
      const error = yield* Effect.flip(initIn(root));
      const after = yield* snapshot(root);
      expect(Schema.is(AlreadyInitialized)(error)).toBe(true);
      expect(after).toEqual(before);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

/** The real file system, whose write of `config.json`, the last file of the new `.cairn/`, does `instead`. */
const configWriteDoes = (
  instead: (
    disk: FileSystem.FileSystem,
    file: string,
  ) => Effect.Effect<void, PlatformError.PlatformError>,
) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const disk = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      return Struct.assign(disk, {
        writeFileString: (file: string, data: string) =>
          path.basename(file) === "config.json"
            ? instead(disk, file)
            : disk.writeFileString(file, data),
      });
    }),
  );

it.effect("init that fails midway leaves no .cairn/ and nothing staged", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* directoryOf;
      const refused = PlatformError.systemError({
        _tag: "PermissionDenied",
        method: "writeFileString",
        module: "FileSystem",
      });
      const exit = yield* Effect.exit(
        initIn(root).pipe(Effect.provide(configWriteDoes(() => Effect.fail(refused)))),
      );
      const left = yield* snapshot(root);
      // Nothing is left for the next init to refuse.
      yield* initIn(root);
      const again = yield* snapshot(root);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(left).toEqual([]);
      expect(Array.map(again, ([name]) => name)).toContain(".cairn/config.json");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("init that cannot read .gitignore fails before it makes .cairn/", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* directoryOf;
      const gitignore = path.join(root, ".gitignore");
      yield* fs.writeFileString(gitignore, "node_modules\n");
      yield* fs.chmod(gitignore, 0o000);
      const exit = yield* Effect.exit(initIn(root));
      const made = yield* fs.exists(path.join(root, ".cairn"));
      const names = yield* fs.readDirectory(root);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(made).toBe(false);
      expect(names).toEqual([".gitignore"]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("init with a .gitignore that is a symbolic link fails with file-error", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* directoryOf;
      const shared = yield* directoryOf;
      const target = path.join(shared, "gitignore");
      yield* fs.writeFileString(target, "node_modules\n");
      yield* fs.symlink(target, path.join(root, ".gitignore"));
      const error = yield* Effect.flip(
        runOperation(initOperation, { agentFiles: false }).pipe(
          Effect.provide(MainCheckout.fixed(root)),
        ),
      );
      expect(error).toMatchObject({
        code: "file-error",
        message: ".gitignore is not a regular file",
      });
      const kept = yield* fs.readFileString(target);
      const made = yield* fs.exists(path.join(root, ".cairn"));
      expect([kept, made]).toEqual(["node_modules\n", false]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("init interrupted midway leaves no .cairn/ and nothing staged", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* directoryOf;
      const started = yield* Deferred.make<void>();
      const stalling = configWriteDoes(() =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      );
      const fiber = yield* Effect.forkChild(initIn(root).pipe(Effect.provide(stalling)));
      yield* Deferred.await(started);
      // prd.md and events.jsonl are written, but only in the staging directory.
      const during = yield* fs.exists(path.join(root, ".cairn"));
      yield* Fiber.interrupt(fiber);
      const after = yield* snapshot(root);
      expect(during).toBe(false);
      expect(after).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "a .cairn/ made while init writes is kept with .gitignore, and init fails with AlreadyInitialized",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* directoryOf;
        const theirs = path.join(root, ".cairn", "prd.md");
        const gitignore = path.join(root, ".gitignore");
        const ignored = `node_modules\n${IGNORED_LINE}\n.env\n`;
        // Another init gets there first, after this one checked, and the person edits .gitignore since.
        const racing = configWriteDoes((disk, file) =>
          disk
            .makeDirectory(path.join(root, ".cairn"))
            .pipe(
              Effect.andThen(disk.writeFileString(theirs, "theirs\n")),
              Effect.andThen(disk.writeFileString(gitignore, ignored)),
              Effect.andThen(disk.writeFileString(file, DEFAULT_CONFIG)),
            ),
        );
        const error = yield* Effect.flip(initIn(root).pipe(Effect.provide(racing)));
        const text = yield* fs.readFileString(theirs);
        const names = yield* fs.readDirectory(path.join(root, ".cairn"));
        const ignoring = yield* fs.readFileString(gitignore);
        expect(Schema.is(AlreadyInitialized)(error)).toBe(true);
        expect(text).toBe("theirs\n");
        expect(names).toEqual(["prd.md"]);
        expect(ignoring).toBe(ignored);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("init renews its lease once its .cairn/ is in place, until it ends", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* directoryOf;
      const directory = path.join(root, ".cairn");
      const placed = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      // Init waits after it renames .cairn/ into place, before it looks at .gitignore again.
      const waiting = Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const disk = yield* FileSystem.FileSystem;
          return Struct.assign(disk, {
            exists: (file: string) =>
              path.basename(file) === ".gitignore"
                ? disk.exists(directory).pipe(
                    Effect.flatMap((ready) =>
                      ready
                        ? Deferred.succeed(placed, undefined).pipe(
                            Effect.andThen(Deferred.await(proceed)),
                          )
                        : Effect.void,
                    ),
                    Effect.andThen(disk.exists(file)),
                  )
                : disk.exists(file),
          });
        }),
      );
      const fiber = yield* runOperation(initOperation, { agentFiles: false }).pipe(
        Effect.provide(Layer.merge(MainCheckout.fixed(root), waiting)),
        Effect.forkChild,
      );
      yield* Deferred.await(placed);
      const renewedAt = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* SqlSchema.findAll({
          Request: Schema.Void,
          Result: Schema.Struct({ renewedAt: Schema.Int }),
          execute: () => sql`SELECT renewed_at FROM operations`,
        })(undefined);
      }).pipe(Effect.provide(sqliteClient(path.join(directory, "cairn.db"))));
      const atRename = yield* renewedAt;
      yield* TestClock.adjust(Duration.seconds(10));
      const tenSecondsOn = yield* renewedAt;
      yield* Deferred.succeed(proceed, undefined);
      yield* Fiber.join(fiber);
      yield* TestClock.adjust(Duration.seconds(30));
      const afterEnd = yield* renewedAt;
      expect([atRename, tenSecondsOn, afterEnd]).toEqual([
        [{ renewedAt: 0 }],
        [{ renewedAt: 10_000 }],
        [{ renewedAt: 10_000 }],
      ]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

// One honest test of the lookup: a real repository with a linked worktree.
it.effect("the main checkout comes from git's common directory, not the worktree", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temporary = yield* directoryOf;
      const base = yield* fs.realPath(temporary);
      const main = path.join(base, "main");
      const linked = path.join(base, "linked");
      yield* fs.makeDirectory(main);
      yield* git(main, ["init", "--quiet"]);
      yield* git(main, ["commit", "--quiet", "--allow-empty", "-m", "First"]);
      yield* git(main, ["worktree", "add", "--quiet", "-b", "feature", linked]);
      const fromLinked = yield* rootOf.pipe(Effect.provide(MainCheckout.layer(linked)));
      expect(fromLinked).toBe(main);
      yield* init().pipe(Effect.provide(MainCheckout.layer(linked)));
      const inMain = yield* fs.exists(path.join(main, ".cairn", "prd.md"));
      const inLinked = yield* fs.exists(path.join(linked, ".cairn"));
      expect(inMain).toBe(true);
      expect(inLinked).toBe(false);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("outside a repository the lookup fails with NotARepository", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* directoryOf;
      const error = yield* Effect.flip(rootOf.pipe(Effect.provide(MainCheckout.layer(root))));
      expect(Schema.is(NotARepository)(error)).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

const agentFixture = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const location = yield* path.fromFileUrl(
      new URL(`./fixtures/agent-files/${name}`, import.meta.url),
    );
    return yield* fs.readFileString(location);
  });

type Box = Effect.Success<typeof sandbox>;

const textAt = (box: Box, relative: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.readFileString(path.join(box.root, relative));
  });

const putAt = (box: Box, relative: string, contents: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(path.join(box.root, relative)), { recursive: true });
    yield* fs.writeFileString(path.join(box.root, relative), contents);
  });

const initRepo = (box: Box, ...flags: ReadonlyArray<string>) =>
  cliLeg(Array.prepend(flags, "init")).pipe(Effect.provide(box.checkout));

/** What `prd init` run by `run` printed. */
const printedBy = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = yield* TestConsole.logLines;
    yield* run;
    const after = yield* TestConsole.logLines;
    return Array.filter(Array.drop(after, Array.length(before)), Predicate.isString);
  });

/** Every file in the repository but git's own and the operation journal, with its contents and modification time. */
const repoFiles = (box: Box) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const names = yield* fs.readDirectory(box.root, { recursive: true });
    return yield* Effect.forEach(
      Array.sort(
        Array.filter(
          names,
          (name) =>
            name !== ".git" &&
            !String.startsWith(".git/")(name) &&
            !String.startsWith(".cairn/cairn.db")(name),
        ),
        String.Order,
      ),
      Effect.fn("init.test.repoFile")(function* (name: string) {
        const info = yield* fs.stat(path.join(box.root, name));
        const text =
          info.type === "File" ? yield* fs.readFileString(path.join(box.root, name)) : "";
        // A directory's time moves when the operation journal's files come and go.
        const modified =
          info.type === "File"
            ? Option.map(info.mtime, (date) => date.getTime())
            : Option.none<number>();
        return { name, text, modified };
      }),
    );
  });

const created = [
  { path: SKILL_PATH, change: "created" },
  { path: AGENTS_PATH, change: "created" },
] as const;

it.effect("init in a new repo writes the shipped skill and an AGENTS.md whose block names it", () =>
  Effect.gen(function* () {
    const box = yield* sandbox;
    const shipped = yield* shippedAgentFiles;
    const lines = yield* printedBy(initRepo(box));
    const skill = yield* textAt(box, SKILL_PATH);
    const agents = yield* textAt(box, AGENTS_PATH);
    expect(skill).toBe(shipped.skill);
    // The skill's directory is named for it, which is how Claude Code finds a project skill.
    expect(String.startsWith("---\nname: cairn\n")(skill)).toBe(true);
    expect(Option.getOrThrow(agentBlockOf(agents))).toEqual(shipped.block);
    expect(Array.some(shipped.block, String.includes(SKILL_PATH))).toBe(true);
    expect(Array.filter(lines, String.includes("created  "))).toEqual([
      `created  ${SKILL_PATH}`,
      `created  ${AGENTS_PATH}`,
    ]);
    expect(Array.some(lines, String.startsWith("Created "))).toBe(true);
  }).pipe(withPlatform),
);

it.effect("init through the operation reports each file as created in a new repo", () =>
  Effect.gen(function* () {
    const box = yield* sandbox;
    const result = yield* runOperation(initOperation, { agentFiles: true }).pipe(
      Effect.provide(box.checkout),
    );
    expect(result.agentFiles).toEqual(created);
    expect(result.created).toContain(".cairn/prd.md");
  }).pipe(withPlatform),
);

it.effect(
  "init adds the block to an AGENTS.md that has text, keeps its bytes, and a second init changes nothing",
  () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const fixture = yield* agentFixture("agents-crlf.txt");
      // Git may normalise the fixture's line endings, so the CRLF is made here, with no final newline.
      const own = String.trimEnd(String.replaceAll(/\r?\n/gu, "\r\n")(fixture));
      yield* putAt(box, AGENTS_PATH, own);
      yield* initRepo(box);
      const agents = yield* textAt(box, AGENTS_PATH);
      expect(String.startsWith(`${own}\r\n\r\n${AGENTS_OPEN}\r\n`)(agents)).toBe(true);
      const before = yield* repoFiles(box);
      const lines = yield* printedBy(initRepo(box));
      const after = yield* repoFiles(box);
      expect(lines).toEqual([`unchanged  ${SKILL_PATH}`, `unchanged  ${AGENTS_PATH}`]);
      expect(after).toEqual(before);
    }).pipe(withPlatform),
);

it.effect(
  "init again brings an older skill up to date and leaves .cairn/ and .gitignore alone",
  () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const shipped = yield* shippedAgentFiles;
      yield* initRepo(box);
      const older = yield* agentFixture("old-skill/SKILL.md");
      yield* putAt(box, SKILL_PATH, older);
      const workspace = yield* box.snapshot;
      const ignored = yield* textAt(box, ".gitignore");
      const lines = yield* printedBy(initRepo(box));
      const skill = yield* textAt(box, SKILL_PATH);
      expect(lines).toEqual([`updated  ${SKILL_PATH}`, `unchanged  ${AGENTS_PATH}`]);
      expect(skill).toBe(shipped.skill);
      const after = yield* box.snapshot;
      const ignoredAfter = yield* textAt(box, ".gitignore");
      expect(after).toEqual(workspace);
      expect(ignoredAfter).toBe(ignored);
    }).pipe(withPlatform),
);

it.effect("init --no-agent-files writes neither file, and fails in a repo that has .cairn/", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const box = yield* sandbox;
    yield* initRepo(box, "--no-agent-files");
    const files = yield* Effect.forEach([SKILL_PATH, AGENTS_PATH], (file) =>
      fs.exists(path.join(box.root, file)),
    );
    const made = yield* fs.exists(path.join(box.root, ".cairn", "prd.md"));
    expect([files, made]).toEqual([[false, false], true]);
    const error = yield* Effect.flip(initRepo(box, "--no-agent-files"));
    expect(error).toMatchObject({ code: "already-initialized" });
    const none = yield* fs.exists(path.join(box.root, SKILL_PATH));
    expect(none).toBe(false);
  }).pipe(withPlatform),
);

it.effect("an AGENTS.md linked to a file in the repo keeps the link and gets the block there", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const box = yield* sandbox;
    yield* putAt(box, "CLAUDE.md", "# Notes\n");
    yield* fs.symlink("CLAUDE.md", path.join(box.root, AGENTS_PATH));
    yield* initRepo(box);
    const link = yield* fs.readLink(path.join(box.root, AGENTS_PATH));
    const target = yield* textAt(box, "CLAUDE.md");
    const shipped = yield* shippedAgentFiles;
    expect(link).toBe("CLAUDE.md");
    expect(String.startsWith(`# Notes\n\n${AGENTS_OPEN}\n`)(target)).toBe(true);
    expect(Option.getOrThrow(agentBlockOf(target))).toEqual(shipped.block);
  }).pipe(withPlatform),
);

it.effect(
  "an AGENTS.md linked to a file outside the repo fails with file-error and leaves it",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const box = yield* sandbox;
      const outside = yield* sandbox;
      const target = path.join(outside.root, "AGENTS.md");
      yield* fs.writeFileString(target, "# Elsewhere\n");
      yield* fs.symlink(target, path.join(box.root, AGENTS_PATH));
      const error = yield* Effect.flip(initRepo(box));
      expect(error).toMatchObject({ code: "file-error" });
      const kept = yield* fs.readFileString(target);
      const link = yield* fs.readLink(path.join(box.root, AGENTS_PATH));
      const skillMade = yield* fs.exists(path.join(box.root, SKILL_PATH));
      expect([kept, link, skillMade]).toEqual(["# Elsewhere\n", target, false]);
    }).pipe(withPlatform),
);

it.effect(
  "an AGENTS.md with only the opening marker fails, names the line and is left as it was",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const box = yield* sandbox;
      const broken = `# Notes\n${AGENTS_OPEN}\nleft over\n`;
      yield* putAt(box, AGENTS_PATH, broken);
      const error = yield* Effect.flip(initRepo(box));
      expect(error).toMatchObject({ code: "invalid-agent-block" });
      expect(error.message).toContain("line 2");
      const kept = yield* textAt(box, AGENTS_PATH);
      const skillMade = yield* fs.exists(path.join(box.root, SKILL_PATH));
      expect([kept, skillMade]).toEqual([broken, false]);
    }).pipe(withPlatform),
);
