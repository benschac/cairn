import { Manifest, SpecSectionId, TaskId } from "@prddd/contract";
import type { ManifestTask } from "@prddd/contract";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { PlatformError } from "effect/PlatformError";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Record,
  Ref,
  Schema,
  Sink,
  Stdio,
  String,
  Struct,
} from "effect";
import { TestConsole } from "effect/testing";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { operations } from "@prddd/contract";
import { trailerProblems } from "../../../scripts/trailers/check.ts";
import { layer as gitLayer } from "../src/git-live.ts";
import { Git, GitHistory } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { briefOperation } from "../src/operations/brief.ts";
import { runOperation } from "../src/operations/run.ts";
import { cliLeg, sandbox, withPlatform } from "./equivalence.ts";
import { clientFor } from "./fixtures/mcp-client.ts";

/**
 * `fixtures/brief/.cairn/` is this repo's `.cairn/` cut down to what a brief of t283 reads: the
 * manifest holds t283, t284 and t285, which stack on one another, and t118 and t127, which t283
 * needs from another stack; `prd.md` and `spec.md` hold the sections those three tasks implement
 * and are built from, copied as they are; `brief.md` is a repo's two steps. There are no
 * `events.jsonl` and no `spec.json`, so none of the five has landed. Each test works on a copy.
 */
const FIXTURE = new URL("./fixtures/brief/.cairn", import.meta.url);

const STACK = ["t283", "t284", "t285"] as const;
const SPEC_SECTIONS: Readonly<Record<string, string>> = {
  t283: "spec.contract.links.statement-step",
  t284: "spec.viewer.deep-links.statement-links",
  t285: "spec.viewer.deep-links.statement-links",
};

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest));

/** A directory holding the checkout's files, read through an in-memory Git. */
interface Box {
  readonly root: string;
  /** The tasks `brief` lands on the in-memory `main` before it runs. */
  readonly landed: ReadonlyArray<string>;
  /** Every file of `.cairn/` with its text. */
  readonly snapshot: Effect.Effect<
    ReadonlyArray<readonly [string, string]>,
    PlatformError,
    FileSystem.FileSystem | Path.Path
  >;
}

interface Setup {
  /** Whether the checkout has `.cairn/brief.md`. */
  readonly brief?: boolean;
  /** The text of `.cairn/brief.md`, in place of the fixture's. */
  readonly steps?: string;
  /** Makes `.cairn/brief.md` a directory, which cannot be read as the repo's steps. */
  readonly briefIsDirectory?: boolean;
  /** Task IDs with a commit on `main` that carries their trailers, which lands them. */
  readonly landed?: ReadonlyArray<string>;
  /** Changes the text of `.cairn/prd.md`. */
  readonly prd?: (text: string) => string;
}

/** Copies the fixture's `.cairn/` to `dir`, changed as `setup` says. */
const install = (dir: string, setup: Setup) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const source = yield* path.fromFileUrl(FIXTURE);
    yield* fs.copy(source, dir);
    if (setup.brief === false) yield* fs.remove(path.join(dir, "brief.md"));
    if (setup.steps !== undefined)
      yield* fs.writeFileString(path.join(dir, "brief.md"), setup.steps);
    if (setup.briefIsDirectory === true) {
      yield* fs.remove(path.join(dir, "brief.md"));
      yield* fs.makeDirectory(path.join(dir, "brief.md"));
    }
    if (setup.prd !== undefined) {
      const file = path.join(dir, "prd.md");
      const text = yield* fs.readFileString(file);
      yield* fs.writeFileString(file, setup.prd(text));
    }
  });

/** A checkout with a copy of the fixture's `.cairn/`, changed as `setup` says. */
const withFixture = <A, E, R>(setup: Setup, body: (box: Box) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const dir = path.join(root, ".cairn");
      yield* install(dir, setup);
      const box: Box = {
        landed: setup.landed ?? [],
        root,
        snapshot: Effect.gen(function* () {
          // `cairn.db` is the operation journal every operation keeps, not the plan.
          const names = yield* fs.readDirectory(dir);
          const files = Array.sort(
            Array.filter(names, (name) => !String.startsWith("cairn.db")(name)),
            String.Order,
          );
          return yield* Effect.forEach(files, (name) =>
            Effect.map(fs.readFileString(path.join(dir, name)), (text) => [name, text] as const),
          );
        }),
      };
      return yield* body(box);
    }),
  ).pipe(withPlatform);

/** What a commit on `main` that lands `taskId` says. */
const landingOf = (taskId: string) => ({
  files: [],
  sections: [SpecSectionId.make(Option.getOrThrow(Record.get(SPEC_SECTIONS, taskId)))],
  session: null,
  subject: `Land ${taskId}`,
  taskId: TaskId.make(taskId),
});

const brief = (box: Box, tasks: ReadonlyArray<string>, base: string | null = null) =>
  Effect.gen(function* () {
    const history = yield* GitHistory;
    // A fixture that cannot be written is a broken test, not an error the brief reports.
    yield* Effect.orDie(
      Effect.forEach(box.landed, (taskId) => history.commit("main", landingOf(taskId))),
    );
    return yield* runOperation(briefOperation, { tasks, base });
  }).pipe(Effect.provide(Layer.merge(Git.memory(), MainCheckout.fixed(box.root))));

/** The viewer link of t284 when `prd brief t284` is given `base`. */
const viewersOf = (base: string | null) =>
  withFixture({}, (box) =>
    Effect.map(brief(box, ["t284"], base), ({ tasks }) => Array.map(tasks, (task) => task.viewer)),
  );

/** The markdown of `prd brief t283` in a checkout set up as `setup` says. */
const markdownOf = (setup: Setup) =>
  withFixture(setup, (box) => Effect.map(brief(box, ["t283"]), ({ markdown }) => markdown));

const fixtureText = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* path.fromFileUrl(FIXTURE);
    return yield* fs.readFileString(path.join(dir, name));
  });

const taskOf = (id: string) =>
  Effect.gen(function* () {
    const manifest = yield* Effect.flatMap(fixtureText("manifest.json"), decodeManifest);
    return yield* Effect.fromOption(Array.findFirst(manifest.tasks, (task) => task.id === id));
  });

const isHeading = (line: string) => /^#{1,6} /u.test(line);

/**
 * The lines a section takes in the fixture's `spec.md`, both included: from its heading to the
 * line before the next heading of any level, or to the file's last line.
 */
const rangeInSpec = (spec: string, section: string) => {
  const lines = Array.fromIterable(String.linesIterator(spec));
  const start = Option.getOrThrow(
    Array.findFirstIndex(
      lines,
      (line) => isHeading(line) && String.endsWith(`{#${section}}`)(line),
    ),
  );
  const next = Array.findFirstIndex(Array.drop(lines, start + 1), isHeading);
  return {
    end: Option.match(next, { onNone: () => Array.length(lines), onSome: (n) => start + 1 + n }),
    start: start + 1,
  };
};

/** The `## <id> · <title>` heading of each task's part, in the order they are printed. */
const partHeadings = (markdown: string) =>
  Array.filter(Array.fromIterable(String.linesIterator(markdown)), String.startsWith("## "));

it.effect(
  "brief t283 gives the stack in build order with each task's part, then the repo's steps",
  () =>
    withFixture({}, (box) =>
      Effect.gen(function* () {
        const result = yield* brief(box, ["t283"]);
        const spec = yield* fixtureText("spec.md");
        const steps = yield* fixtureText("brief.md");
        const tasks = yield* Effect.forEach(STACK, taskOf);
        expect(Array.map(result.tasks, (task) => task.id)).toEqual(STACK);
        expect(partHeadings(result.markdown)).toEqual(
          Array.map(tasks, (task) => `## ${task.id} · ${task.title}`),
        );
        // The first task is on main, once the two tasks it needs on other stacks have landed.
        expect(result.markdown).toContain(
          "- Branch: cairn-mvp/283-add-the-statement-step-to-the-link-schema, on main once t118 and t127 have landed\n" +
            "- Model: sonnet, low reasoning\n" +
            "- Viewer: http://localhost:4310/task/t283\n",
        );
        yield* Effect.forEach(tasks, (task) => {
          const section = Option.getOrThrow(Record.get(SPEC_SECTIONS, task.id));
          const range = rangeInSpec(spec, section);
          expect(result.markdown).toContain(`- Branch: ${task.branch}, on `);
          expect(result.markdown).toContain(
            `- ${section} · .cairn/spec.md lines ${range.start}–${range.end}\n`,
          );
          expect(result.markdown).toContain(
            `End every commit with:\nCairn-Task: ${task.id}\nCairn-Section: ${section}`,
          );
          expect(Array.findFirst(result.tasks, (item) => item.id === task.id)).toEqual(
            Option.some(
              expect.objectContaining({
                branch: task.branch,
                specSections: [{ id: section, path: ".cairn/spec.md", range }],
                trailers: [`Cairn-Task: ${task.id}`, `Cairn-Section: ${section}`],
              }),
            ),
          );
          return Effect.void;
        });
        // Each task has the statements its spec section implements.
        expect(result.markdown).toContain(
          "Done when:\n- Opening the link to `prd.launch.workspaces#v3` scrolls the PRD",
        );
        expect(result.markdown).toContain("\n- Clicking a PRD section, list item or statement ID");
        // The two viewer sections are one section's range, which stops at the next heading.
        const viewer = rangeInSpec(spec, "spec.viewer.deep-links.statement-links");
        expect(viewer.end).toBeLessThan(
          Array.length(Array.fromIterable(String.linesIterator(spec))),
        );
        // t283 is on main, t284 on t283's branch and t285 on t284's.
        const parents = Array.prepend(
          Array.map(tasks, (task) => task.branch),
          "main",
        );
        yield* Effect.forEach(Array.zip(tasks, parents), ([task, parent]) => {
          expect(result.markdown).toContain(`- Branch: ${task.branch}, on ${parent}`);
          return Effect.void;
        });
        expect(String.endsWith(`\n\n---\n\n${steps}`)(result.markdown)).toBe(true);
      }),
    ),
);

it.effect("without .cairn/brief.md the brief is the plan's part alone", () =>
  withFixture({ brief: false }, (box) =>
    Effect.gen(function* () {
      const result = yield* brief(box, ["t283"]);
      expect(result.steps).toBeNull();
      expect(Array.map(result.tasks, (task) => task.id)).toEqual(STACK);
      expect(result.markdown).not.toContain("\n---\n");
      expect(
        String.endsWith("Cairn-Section: spec.viewer.deep-links.statement-links")(result.markdown),
      ).toBe(true);
    }),
  ),
);

it.effect("brief t283 t285 gives those two tasks and not t284", () =>
  withFixture({}, (box) =>
    Effect.gen(function* () {
      const result = yield* brief(box, ["t283", "t285"]);
      expect(Array.map(result.tasks, (task) => task.id)).toEqual(["t283", "t285"]);
      expect(Array.map(partHeadings(result.markdown), String.slice(3, 7))).toEqual([
        "t283",
        "t285",
      ]);
      expect(result.markdown).not.toContain("t284");
    }),
  ),
);

it.effect.prop(
  "any naming of tasks of the stack gives those tasks, once each, in build order",
  [Schema.NonEmptyArray(Schema.Literals(STACK))],
  ([named]) =>
    withFixture({}, (box) =>
      Effect.gen(function* () {
        const result = yield* brief(box, named);
        // A lone root means its whole stack; anything else means exactly the named tasks.
        const expected =
          Array.length(named) === 1 && named[0] === "t283"
            ? STACK
            : Array.filter(STACK, (id) => Array.contains(named, id));
        expect(Array.map(result.tasks, (task) => task.id)).toEqual(expected);
        expect(partHeadings(result.markdown)).toHaveLength(Array.length(expected));
      }),
    ),
  { arbitrary: { runs: 10 } },
);

it.effect("naming the root twice gives the root alone, not its stack", () =>
  withFixture({}, (box) =>
    Effect.gen(function* () {
      const result = yield* brief(box, ["t283", "t283"]);
      expect(Array.map(result.tasks, (task) => task.id)).toEqual(["t283"]);
    }),
  ),
);

it.effect("an unknown ID fails with unknown-task naming it, and prints no brief", () =>
  withFixture({}, (box) =>
    Effect.gen(function* () {
      const alone = yield* Effect.flip(brief(box, ["t999"]));
      expect(alone).toMatchObject({
        code: "unknown-task",
        hint: "Run prd status to list the plan's tasks.",
        message: "Unknown task t999: .cairn/manifest.json has no such task.",
      });
      // A task that exists does not make up for one that does not.
      const mixed = yield* Effect.flip(brief(box, ["t283", "t998", "t999"]));
      expect(mixed.code).toBe("unknown-task");
      expect(mixed.message).toContain("t998");
      expect(mixed.message).toContain("t999");
      expect(mixed.message).not.toContain("t283");
    }),
  ),
);

it.effect("an unknown ID fails with unknown-task even when .cairn/brief.md cannot be read", () =>
  withFixture({ briefIsDirectory: true }, (box) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(brief(box, ["t283", "t999"]));
      expect(error).toMatchObject({
        code: "unknown-task",
        message: "Unknown task t999: .cairn/manifest.json has no such task.",
      });
      // The file is read for a brief, so for known tasks its failure is not hidden.
      const known = yield* Effect.flip(brief(box, ["t283"]));
      expect(known.code).not.toBe("unknown-task");
    }),
  ),
);

it.effect(
  "tasks that have landed are left out, and a brief of only landed tasks has no tasks",
  () =>
    Effect.gen(function* () {
      yield* withFixture({ landed: ["t283"] }, (box) =>
        Effect.gen(function* () {
          const result = yield* brief(box, ["t283"]);
          expect(Array.map(result.tasks, (task) => task.id)).toEqual(["t284", "t285"]);
          expect(result.markdown).not.toContain("t283 ·");
        }),
      );
      yield* withFixture({ landed: STACK }, (box) =>
        Effect.gen(function* () {
          const result = yield* brief(box, ["t283", "t285"]);
          expect(result.tasks).toEqual([]);
          const steps = yield* fixtureText("brief.md");
          expect(result.markdown).toBe("");
          expect(result.steps).toBe(steps);
        }),
      );
    }),
);

it.effect("base sets the viewer link: the default, another base, or the path alone", () =>
  Effect.gen(function* () {
    const byDefault = yield* viewersOf(null);
    const another = yield* viewersOf("https://viewer.example");
    const pathAlone = yield* viewersOf("");
    expect(byDefault).toEqual(["http://localhost:4310/task/t284"]);
    expect(another).toEqual(["https://viewer.example/task/t284"]);
    expect(pathAlone).toEqual(["/task/t284"]);
  }),
);

it.effect("a draft statement is marked as a draft", () =>
  Effect.gen(function* () {
    const drafted = yield* markdownOf({
      prd: String.replace("  - Opening the link to", "  - Draft: Opening the link to"),
    });
    expect(drafted).toContain(
      "- DRAFT, nobody has agreed to this: Opening the link to `prd.launch.workspaces#v3`",
    );
    const plain = yield* markdownOf({});
    expect(plain).not.toContain("DRAFT");
  }),
);

it.effect("brief writes nothing in the checkout", () =>
  withFixture({}, (box) =>
    Effect.gen(function* () {
      const before = yield* box.snapshot;
      yield* brief(box, ["t283"]);
      yield* Effect.flip(brief(box, ["t999"]));
      const after = yield* box.snapshot;
      expect(after).toEqual(before);
    }),
  ),
);

/** What `git interpret-trailers --parse` reads from a commit message, as the commit-msg hook asks it. */
const trailersOf = (message: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = path.join(dir, "COMMIT_EDITMSG");
    yield* fs.writeFileString(file, message);
    return yield* spawner.string(ChildProcess.make("git", ["interpret-trailers", "--parse", file]));
  });

it.effect(
  "the trailers printed for a task, written as a commit message, pass the commit-msg check",
  () =>
    withFixture({}, (box) =>
      Effect.scoped(
        Effect.gen(function* () {
          const result = yield* brief(box, ["t283"]);
          yield* Effect.forEach(result.tasks, (printed) =>
            Effect.gen(function* () {
              const task: ManifestTask = yield* taskOf(printed.id);
              const message = `Add the thing\n\nWhat it does.\n\n${Array.join(printed.trailers, "\n")}\n`;
              const parsed = yield* trailersOf(message);
              expect(trailerProblems(task, parsed)).toEqual([]);
              // The same lines are in the markdown the agent reads.
              expect(result.markdown).toContain(Array.join(printed.trailers, "\n"));
              // The check can fail: with the section line left out, it does.
              const without = Array.filter(printed.trailers, String.startsWith("Cairn-Task:"));
              const partial = yield* trailersOf(`Add the thing\n\n${Array.join(without, "\n")}\n`);
              expect(trailerProblems(task, partial)).toEqual(["no Cairn-Section trailer"]);
            }),
          );
        }),
      ),
    ),
);

const encodeOutput = Schema.encodeSync(operations.brief.output);
const encodeJsonOutput = Schema.encodeSync(Schema.fromJsonString(operations.brief.output));

type Repo = Effect.Success<typeof sandbox>;

/** The three ways to ask the same question of a checkout. */
const legsOf = (repo: Repo, client: Client) => {
  const services = Layer.merge(repo.checkout, gitLayer(repo.root));
  return {
    /** `prd brief <args>` through the CLI. */
    cli: (args: ReadonlyArray<string>) =>
      cliLeg(Array.prepend(args, "brief")).pipe(Effect.provide(repo.checkout)),
    /** The `brief` operation, as the JSON adapter runs it. */
    json: (input: unknown) => runOperation(briefOperation, input).pipe(Effect.provide(services)),
    /** The `brief` MCP tool, called through the SDK client of a `prd mcp` child process on stdio. */
    mcp: (input: Record<string, unknown>) =>
      Effect.promise(() => client.callTool({ name: "brief", arguments: input })),
  };
};

/** What `run` writes on standard output, byte for byte, as `Stdio` is given it. */
const stdoutOf = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const chunks = yield* Ref.make<ReadonlyArray<string>>([]);
    const decoder = new TextDecoder();
    yield* run.pipe(
      Effect.provideService(
        Stdio.Stdio,
        Struct.assign(stdio, {
          stdout: () =>
            Sink.forEach((chunk: string | Uint8Array) =>
              Ref.update(
                chunks,
                Array.append(Predicate.isString(chunk) ? chunk : decoder.decode(chunk)),
              ),
            ),
        }),
      ),
    );
    const written = yield* Ref.get(chunks);
    return Array.join(written, "");
  });

/** A real git checkout holding the fixture's `.cairn/`, changed as `setup` says. */
const inRepo = <A, E, R>(
  setup: Setup,
  body: (legs: ReturnType<typeof legsOf>) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const repo = yield* sandbox;
      yield* install(path.join(repo.root, ".cairn"), setup);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      // A commit on main with a task's trailers lands it.
      yield* Effect.forEach(setup.landed ?? [], (taskId) =>
        spawner.exitCode(
          ChildProcess.make("git", [
            "-C",
            repo.root,
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
            "commit",
            "--allow-empty",
            "-qm",
            `Land ${taskId}`,
            "-m",
            `Cairn-Task: ${taskId}\nCairn-Section: ${landingOf(taskId).sections[0]}`,
          ]),
        ),
      );
      const client = yield* clientFor(repo.root);
      return yield* body(legsOf(repo, client));
    }),
  ).pipe(withPlatform);

const lastLine = Effect.map(TestConsole.logLines, (lines) => Option.getOrThrow(Array.last(lines)));

it.effect("a stack gives the same brief through the CLI, JSON and MCP", () =>
  inRepo({}, ({ cli, json, mcp }) =>
    Effect.gen(function* () {
      const result = yield* json({ tasks: ["t283"], base: null });
      const encoded = encodeOutput(result);
      // The CLI writes the markdown to standard output, byte for byte.
      const printed = yield* stdoutOf(cli(["t283"]));
      expect(printed).toBe(encoded.markdown);
      yield* cli(["t283", "--json"]);
      const printedJson = yield* lastLine;
      expect(printedJson).toBe(encodeJsonOutput(result));
      const called = yield* mcp({ tasks: ["t283"], base: null });
      expect(called.structuredContent).toEqual(encoded);
      expect(called.content).toEqual([
        expect.objectContaining({ type: "text", text: encoded.markdown }),
      ]);
      expect(called.isError).toBeFalsy();
      // `--base ""` is the path alone in each.
      yield* cli(["t284", "--base", "", "--json"]);
      const alone = yield* lastLine;
      const viaMcp = yield* mcp({ tasks: ["t284"], base: "" });
      expect(alone).toContain('"viewer":"/task/t284"');
      expect(viaMcp.structuredContent).toMatchObject({ tasks: [{ viewer: "/task/t284" }] });
    }),
  ),
);

it.effect(
  "brief.md without a final newline is printed byte for byte, with nothing added",
  () =>
    Effect.gen(function* () {
      const steps = "- Run pnpm check\n- Open the pull request";
      yield* inRepo({ steps }, ({ cli, json, mcp }) =>
        Effect.gen(function* () {
          const printed = yield* stdoutOf(cli(["t283"]));
          const result = yield* json({ tasks: ["t283"], base: null });
          expect(String.endsWith(`\n\n---\n\n${steps}`)(printed)).toBe(true);
          expect(printed).toBe(encodeOutput(result).markdown);
          const called = yield* mcp({ tasks: ["t283"], base: null });
          expect(called.content).toEqual([expect.objectContaining({ text: printed })]);
        }),
      );
      // With no brief.md the plan's part alone ends in a trailer line, which gets the one newline
      // every command's output ends in.
      yield* inRepo({ brief: false }, ({ cli, json }) =>
        Effect.gen(function* () {
          const printed = yield* stdoutOf(cli(["t283"]));
          const result = yield* json({ tasks: ["t283"], base: null });
          expect(printed).toBe(`${encodeOutput(result).markdown}\n`);
        }),
      );
    }),
  60_000,
);

it.effect("an unknown task gives the same unknown-task code through the CLI, JSON and MCP", () =>
  inRepo({}, ({ cli, json, mcp }) =>
    Effect.gen(function* () {
      const cliError = yield* Effect.flip(cli(["t998", "t283", "t999"]));
      const jsonError = yield* Effect.flip(json({ tasks: ["t998", "t283", "t999"], base: null }));
      const called = yield* mcp({ tasks: ["t998", "t283", "t999"], base: null });
      expect(cliError).toMatchObject({ code: "unknown-task", field: "tasks" });
      expect(jsonError).toMatchObject({ code: "unknown-task", field: "tasks" });
      expect(called.isError).toBe(true);
      expect(called.structuredContent).toMatchObject({ code: "unknown-task", field: "tasks" });
      // One line on standard error for each unknown ID, and no brief on standard output.
      const errors = yield* TestConsole.errorLines;
      expect(
        Array.flatMap(errors, (line) => (Predicate.isString(line) ? String.split("\n")(line) : [])),
      ).toEqual([
        "Unknown task t998: .cairn/manifest.json has no such task.",
        "Unknown task t999: .cairn/manifest.json has no such task.",
      ]);
      const printed = yield* TestConsole.logLines;
      expect(printed).toEqual([]);
    }),
  ),
);

it.effect("tasks that have all landed give a message, and succeed, in each", () =>
  inRepo({ landed: STACK }, ({ cli, json, mcp }) =>
    Effect.gen(function* () {
      yield* cli(["t283"]);
      const printed = yield* lastLine;
      expect(printed).toBe("Every task named has landed.");
      const result = yield* json({ tasks: ["t283"], base: null });
      expect(result).toMatchObject({ tasks: [], markdown: "" });
      const called = yield* mcp({ tasks: ["t283"], base: null });
      expect(called.isError).toBeUndefined();
      expect(called.content).toEqual([
        expect.objectContaining({ type: "text", text: "Every task named has landed." }),
      ]);
    }),
  ),
);
