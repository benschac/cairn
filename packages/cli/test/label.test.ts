import { Judgments, Manifest } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Record,
  Schema,
  Scope,
  String,
} from "effect";
import { SqlClient } from "effect/sql";
import { TestConsole } from "effect/testing";

import { label, LabelRefused } from "../src/commands/label.ts";
import { commands } from "../src/commands/index.ts";
import { Git } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { judgeOperation } from "../src/operations/judge.ts";
import { runOperation } from "../src/operations/run.ts";
import { migrations, sqliteClient } from "../src/trace-store.ts";
import { scriptedJudge } from "./scripted-judge.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJudgments = Schema.decodeUnknownSync(Schema.fromJsonString(Judgments));
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));

const PRD = "# Product {#prd.product}\n\n## Store {#prd.store}\n";
const specWith = (body: string) =>
  `# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: \`prd.store\`\n\n${body}\n`;
const manifestOf = (title: string) =>
  encodeJson({
    baseBranch: "main",
    feature: "product",
    tasks: [
      {
        branch: "cairn-mvp/03-store",
        commits: [],
        dependsOn: [],
        files: ["src/store.ts"],
        humanGate: { reasons: [], required: false },
        id: "t3",
        model: "sonnet",
        parent: null,
        prdSections: ["prd.store"],
        reasoning: "high",
        sessions: [],
        specSections: ["spec.store"],
        status: "pending",
        title,
        worktree: null,
      },
    ],
    version: 1,
  });

/** What the judge says of a task's size, by the task's title: right, too large, or not sure. */
const SIZES: Record<string, { readonly confidence: number; readonly label: string }> = {
  Large: { confidence: 0.95, label: "too_large" },
  Right: { confidence: 0.95, label: "right" },
  Vague: { confidence: 0.2, label: "right" },
};
const sizeScript = {
  answer: (title: string, question: string) =>
    question === "size" ? Record.get(SIZES, title) : Option.none(),
};

const files = (title: string): Record<string, string> => ({
  ".cairn/manifest.json": manifestOf(title),
  ".cairn/prd.md": PRD,
  ".cairn/spec.md": specWith("Keep every note in one file on disk."),
});

interface LabelRow {
  readonly actor: string;
  readonly answer: string;
  readonly at: string;
  readonly exampleId: string;
  readonly question: string;
}

/** A temporary main checkout holding `files`, in which `prd judge` and `prd label` run. */
const repository = (title: string, extra: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const put = (name: string, content: string) =>
      fs
        .makeDirectory(path.dirname(path.join(root, name)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(root, name), content)));
    const read = (name: string) => fs.readFileString(path.join(root, ".cairn", name));
    yield* Effect.forEach(Record.toEntries({ ...files(title), ...extra }), ([name, content]) =>
      put(name, content),
    );
    const judge = (fresh = false) =>
      runOperation(judgeOperation, { fresh, strict: false }).pipe(
        Effect.provide(Layer.mergeAll(scriptedJudge(sizeScript), MainCheckout.fixed(root))),
      );
    const labelAs = (
      target: string,
      question: string,
      answer: string,
      user: Option.Option<string> = Option.some("Ada"),
    ) =>
      label(target, question, answer).pipe(
        Effect.provide(
          Layer.mergeAll(MainCheckout.fixed(root), Git.memory("main", user), NodeServices.layer),
        ),
      );
    const query = <A>(run: (sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>) =>
      SqlClient.SqlClient.use(run).pipe(
        Effect.provide(
          migrations.pipe(Layer.provideMerge(sqliteClient(path.join(root, ".cairn", "cairn.db")))),
        ),
        Effect.orDie,
      );
    // The database as it is, with no migration run on it.
    const raw = <A>(run: (sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>) =>
      SqlClient.SqlClient.use(run).pipe(
        Effect.provide(sqliteClient(path.join(root, ".cairn", "cairn.db"))),
        Effect.orDie,
      );
    const labels = query(
      (sql) =>
        sql<LabelRow>`select example_id, question, answer, actor, at from labels order by rowid`,
    );
    const snapshot = Effect.forEach(["manifest.json", "spec.md", "prd.md", "judgments.json"], read);
    return { judge, labelAs, labels, put, query, raw, read, root, snapshot };
  }).pipe(Effect.orDie);

const inRepository = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer));

const LEVEL_RIGHT = '{"type":"level","value":"right"}';

it.effect.each([
  ["Right", "pass"],
  ["Large", "flag"],
  ["Vague", "unsure"],
] as const)("prd label t3 size right is recorded when the judgment was %s", ([title, verdict]) =>
  inRepository(
    Effect.gen(function* () {
      const { judge, labelAs, labels, query } = yield* repository(title);
      yield* judge();
      const judged = yield* query(
        (sql) =>
          sql<{ readonly id: string; readonly verdict: string }>`
            select id, verdict from judge_examples where question = 'size' and target = ${encodeJson({ id: "t3", kind: "task" })}`,
      );
      expect(Array.map(judged, ({ verdict: found }) => found)).toEqual([verdict]);
      yield* labelAs("t3", "size", "right");
      const stored = yield* labels;
      expect(
        Array.map(stored, ({ actor, answer, exampleId, question }) => ({
          actor,
          answer,
          exampleId,
          question,
        })),
      ).toEqual([
        { actor: "human:Ada", answer: LEVEL_RIGHT, exampleId: judged[0]?.id, question: "size" },
      ]);
      const printed = yield* TestConsole.logLines;
      expect(printed).toContain(
        `labelled t3 size right (example ${judged[0]?.id}, judged ${verdict})`,
      );
    }),
  ),
);

it.effect("the label goes on the newest example of the input the person was shown", () =>
  inRepository(
    Effect.gen(function* () {
      const { judge, labelAs, labels, query } = yield* repository("Right");
      yield* judge();
      yield* judge(true);
      const rows = yield* query(
        (sql) =>
          sql<{ readonly id: string }>`
            select id from judge_examples where question = 'size' and target = ${encodeJson({ id: "t3", kind: "task" })} order by rowid`,
      );
      expect(Array.length(rows)).toBe(2);
      yield* labelAs("t3", "size", "right");
      const stored = yield* labels;
      expect(Array.map(stored, ({ exampleId }) => exampleId)).toEqual([rows[1]?.id]);
    }),
  ),
);

it.effect(
  "a person labelling again replaces their label, and another person's stays beside it",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, labelAs, labels } = yield* repository("Large");
        yield* judge();
        yield* labelAs("t3", "size", "right");
        yield* labelAs("t3", "size", "too_large");
        const replaced = yield* labels;
        expect(Array.map(replaced, ({ actor, answer }) => [actor, answer] as const)).toEqual([
          ["human:Ada", '{"type":"level","value":"too_large"}'],
        ]);
        yield* labelAs("t3", "size", "too_small", Option.some("Grace"));
        const both = yield* labels;
        expect(Array.map(both, ({ actor }) => actor)).toEqual(["human:Ada", "human:Grace"]);
        yield* labelAs("t3", "size", "too_large", Option.some("Grace"));
        const stored = yield* labels;
        expect(Array.map(stored, ({ answer }) => answer)).toEqual([
          '{"type":"level","value":"too_large"}',
          '{"type":"level","value":"too_large"}',
        ]);
      }),
    ),
);

it.effect(
  "a label changes no file, and the next judge gives the task the same verdict, model and gate",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, labelAs, read, root, snapshot } = yield* repository("Large");
        yield* judge();
        const before = yield* snapshot;
        yield* labelAs("t3", "size", "too_large");
        const after = yield* snapshot;
        expect(after).toEqual(before);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const events = yield* fs.exists(path.join(root, ".cairn", "events.jsonl"));
        expect(events).toBe(false);
        yield* judge();
        yield* judge(true);
        const manifestText = yield* read("manifest.json");
        const manifest = decodeManifest(manifestText);
        expect(manifest.tasks[0]).toMatchObject({
          humanGate: { required: false },
          model: "sonnet",
        });
        const judgmentsText = yield* read("judgments.json");
        const judgments = decodeJudgments(judgmentsText);
        const verdicts = Array.map(
          judgments.judgments,
          ({ question, target, verdict }) => [target.kind, question, verdict] as const,
        );
        expect(verdicts).toContainEqual(["task", "size", "flag"]);
        expect(manifestText).toBe(before[0]);
      }),
    ),
);

const refusal = <A, E>(effect: Effect.Effect<A, E | LabelRefused>) =>
  Effect.flatMap(Effect.flip(effect), (error) =>
    Schema.is(LabelRefused)(error)
      ? Effect.succeed(error.message)
      : Effect.die(new Error("expected a LabelRefused")),
  );

it.effect("refuses an unknown target or question, and an answer the question does not take", () =>
  inRepository(
    Effect.gen(function* () {
      const { judge, labelAs, labels, snapshot } = yield* repository("Right");
      yield* judge();
      const before = yield* snapshot;
      const messages = yield* Effect.forEach(
        [
          labelAs("t99", "size", "right"),
          labelAs("t3", "colour", "right"),
          // The stack's size is not labelled.
          labelAs("stack", "size", "right"),
          labelAs("t3", "size", "huge"),
          labelAs("t3", "reasoning", "yes"),
          labelAs("t3", "inScope", "right"),
          labelAs("t3", "size", "right", Option.none()),
        ],
        refusal,
      );
      expect(messages).toEqual([
        expect.stringContaining("t99 is not a task"),
        expect.stringContaining("colour is not a question"),
        expect.stringContaining("size is not a question labelled on stack"),
        expect.stringContaining("the answers are too_small, right, too_large"),
        expect.stringContaining("the answers are low, medium, high"),
        expect.stringContaining("the answers are yes and no"),
        expect.stringContaining("user.name"),
      ]);
      const stored = yield* labels;
      const after = yield* snapshot;
      expect(stored).toEqual([]);
      expect(after).toEqual(before);
    }),
  ),
);

it.effect(
  "refuses a target with no stored example and names prd judge --fresh, creating no database",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { labelAs, root } = yield* repository("Right");
        const message = yield* refusal(labelAs("t3", "size", "right"));
        expect(message).toBe(
          "t3 has no stored example of its size judgment. Run prd judge --fresh.",
        );
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const created = yield* fs.exists(path.join(root, ".cairn", "cairn.db"));
        expect(created).toBe(false);
      }),
    ),
);

it.effect(
  "a section edited and judged again with a failing Redactor is not labelled on its earlier example",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, labelAs, labels, put } = yield* repository("Right");
        yield* judge();
        yield* put(
          ".cairn/spec.md",
          specWith("Keep every note in one file, and a copy in the cloud."),
        );
        // A .env the Redactor cannot read safely makes it fail closed, so the new input has no example.
        yield* put(".env", 'NOTE_KEY="never closed\n');
        yield* judge();
        const message = yield* refusal(labelAs("spec.store", "size", "right"));
        expect(message).toBe(
          "spec.store has no stored example of its size judgment. Run prd judge --fresh.",
        );
        const stored = yield* labels;
        expect(stored).toEqual([]);
      }),
    ),
);

it.effect("a database from before the examples table is refused and not migrated", () =>
  inRepository(
    Effect.gen(function* () {
      const { judge, labelAs, raw } = yield* repository("Right");
      yield* judge();
      yield* raw((sql) =>
        sql`drop table labels`.pipe(
          Effect.andThen(sql`drop table judge_examples`),
          Effect.andThen(sql`delete from effect_sql_migrations where migration_id = 8`),
        ),
      );
      const message = yield* refusal(labelAs("t3", "size", "right"));
      expect(message).toContain("has no stored example");
      const tables = yield* raw(
        (sql) =>
          sql<{
            readonly name: string;
          }>`select name from sqlite_master where name in ('labels', 'judge_examples')`,
      );
      expect(tables).toEqual([]);
    }),
  ),
);

it.effect("labels a judgment whose task is not in the manifest yet", () =>
  inRepository(
    Effect.gen(function* () {
      const { judge, labels, labelAs, root } = yield* repository("Large");
      yield* judge();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.remove(path.join(root, ".cairn", "manifest.json"));
      yield* labelAs("t3", "size", "too_large");
      const stored = yield* labels;
      expect(Array.map(stored, ({ actor }) => actor)).toEqual(["human:Ada"]);
    }),
  ),
);

it("prd has a label command", () => {
  expect(Array.some(commands, (command) => String.startsWith("label")(command.name))).toBe(true);
});
