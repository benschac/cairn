import { Judgments, Manifest, Sha256Hex, TaskDraft } from "@prddd/contract";
import type { Judgment } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  ConfigProvider,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Record,
  Schema,
  Scope,
  String,
} from "effect";
import { SqlClient } from "effect/sql";
import { TestConsole } from "effect/testing";

import { ExampleStore } from "../src/examples.ts";
import { Git } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { judgeOperation } from "../src/operations/judge.ts";
import { runOperation } from "../src/operations/run.ts";
import { Planner } from "../src/planner.ts";
import { Redactor } from "../src/redactor.ts";
import { migrations, sqliteClient } from "../src/trace-store.ts";
import { stubPlanner } from "./fixtures/stub-planner.ts";
import { scriptedTerminal } from "./fixtures/scripted-terminal.ts";
import { terminalPlan } from "./fixtures/plan-terminal.ts";
import { scriptedJudge } from "./scripted-judge.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJudgments = Schema.decodeUnknownSync(Schema.fromJsonString(Judgments));
const decodeLevels = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ label: Schema.String }))),
);
const decodeText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));
const decodeAnswers = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ answer: Schema.Unknown, question: Schema.String })),
  ),
);

const PRD = "# Product {#prd.product}\n\n## Store {#prd.store}\n";
const specWith = (body: string) =>
  `# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: \`prd.store\`\n\n${body}\n`;
const ORIGINAL = "Keep every note in one file on disk.";
const EDITED = "Keep every note in one file on disk, and keep a copy in the cloud.";
const MANIFEST = encodeJson({
  baseBranch: "main",
  feature: "product",
  tasks: [
    {
      branch: "cairn-mvp/01-store",
      commits: [],
      dependsOn: [],
      files: ["src/store.ts"],
      humanGate: { reasons: [], required: false },
      id: "t1",
      model: "sonnet",
      parent: null,
      prdSections: ["prd.store"],
      reasoning: "high",
      sessions: [],
      specSections: ["spec.store"],
      status: "pending",
      title: "Add the store",
      worktree: null,
    },
  ],
  version: 1,
});

const FILES: Record<string, string> = {
  ".cairn/manifest.json": MANIFEST,
  ".cairn/prd.md": PRD,
  ".cairn/spec.md": specWith(ORIGINAL),
};

/** What a `judge_examples` row holds, as the client reads it. */
interface Row {
  readonly answers: string;
  readonly call: string;
  readonly criteria: string;
  readonly id: string;
  readonly input: string;
  readonly inputHash: string;
  readonly question: string;
  readonly side: string;
  readonly target: string;
  readonly verdict: string;
  readonly wording: string;
}

const SECTION = encodeJson({ id: "spec.store", kind: "section" });

/** A temporary main checkout holding `files`, which `prd judge` runs in as an operation. */
const repository = (files: Record<string, string> = FILES) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const put = (name: string, content: string) =>
      fs
        .makeDirectory(path.dirname(path.join(root, name)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(root, name), content)));
    yield* Effect.forEach(Record.toEntries(files), ([name, content]) => put(name, content), {
      discard: true,
    });
    const database = path.join(root, ".cairn", "cairn.db");
    const judge = (fresh = false) =>
      runOperation(judgeOperation, { fresh, strict: false }).pipe(
        Effect.provide(Layer.mergeAll(scriptedJudge(), MainCheckout.fixed(root))),
      );
    const query = <A>(run: (sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>) =>
      SqlClient.SqlClient.use(run).pipe(
        Effect.provide(migrations.pipe(Layer.provideMerge(sqliteClient(database)))),
        Effect.orDie,
      );
    const rows = query((sql) => sql<Row>`select * from judge_examples order by at, id`);
    const judgments = fs
      .readFileString(path.join(root, ".cairn", "judgments.json"))
      .pipe(Effect.map(decodeJudgments), Effect.orDie);
    return { judge, judgments, put, query, root, rows };
  });

const inRepository = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer));

const ofSection = (rows: ReadonlyArray<Row>) => Array.filter(rows, (row) => row.target === SECTION);

it.effect(
  "prd judge stores one row per judgment asked, holding the section text and every answer",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, judgments, rows } = yield* repository();
        yield* judge();
        const stored = yield* rows;
        const written = yield* judgments;
        expect(Array.length(stored)).toBe(Array.length(written.judgments));
        const section = ofSection(stored);
        const own = Array.filter(
          written.judgments,
          ({ target }) => target.kind === "section" && target.id === "spec.store",
        );
        expect(Array.length(section)).toBe(Array.length(own));
        expect(Array.length(section)).toBeGreaterThan(1);
        // One request answered them all: one call, and each row holds the answers of every question.
        expect(Array.length(Array.dedupe(Array.map(section, ({ call }) => call)))).toBe(1);
        Array.forEach(section, (row) => {
          expect(row.input).toContain(ORIGINAL);
          expect(row.side).toBe("[]");
          expect(decodeAnswers(row.answers)).toEqual(
            Array.map(own, ({ answer, question }) => ({ answer, question })),
          );
        });
        // Each row has the verdict of its own judgment, and the wording of its own question.
        Array.forEach(own, (judgment: Judgment) => {
          const row = Array.findFirst(section, ({ question }) => question === judgment.question);
          expect(Option.map(row, ({ verdict }) => verdict)).toEqual(Option.some(judgment.verdict));
          expect(Option.map(row, ({ inputHash }) => inputHash)).toEqual(
            Option.some(judgment.inputHash),
          );
          expect(Option.exists(row, ({ wording }) => String.isNonEmpty(wording))).toBe(true);
        });
        // The levels a rate question was given, with their descriptions, are kept with its row.
        const size = yield* Effect.fromOption(
          Array.findFirst(section, ({ question }) => question === "size"),
        );
        expect(Array.map(decodeLevels(size.criteria), ({ label }) => label)).toEqual([
          "too_small",
          "right",
          "too_large",
        ]);
        expect(String.isNonEmpty(decodeText(size.wording))).toBe(true);
      }),
    ),
);

it.effect(
  "an edited section keeps its first row whole, and judging it again adds a row with no label",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, put, query, rows } = yield* repository();
        yield* judge();
        const first = yield* rows;
        const labelled = yield* Effect.fromOption(
          Array.findFirst(ofSection(first), ({ question }) => question === "size"),
        );
        yield* query(
          (sql) =>
            sql`insert into labels (id, example_id, question, answer, actor, at)
              values ('l1', ${labelled.id}, 'size', '{"type":"level","value":"too_large"}', 'human:Ada', '2026-12-02T00:00:00.000Z')`,
        );
        yield* put(".cairn/spec.md", specWith(EDITED));
        yield* judge();
        const after = yield* rows;
        // The first rows are as they were, and still hold the text the judge was given.
        Array.forEach(first, (row) => expect(after).toContainEqual(row));
        Array.forEach(ofSection(first), (row) => {
          expect(row.input).toContain(ORIGINAL);
          expect(row.input).not.toContain(EDITED);
        });
        const added = Array.filter(ofSection(after), (row) => !Array.contains(first, row));
        expect(Array.length(added)).toBe(Array.length(ofSection(first)));
        Array.forEach(added, (row) => {
          expect(row.input).toContain(EDITED);
          expect(row.inputHash).not.toBe(labelled.inputHash);
        });
        const labels = yield* query(
          (sql) =>
            sql<{ readonly exampleId: string; readonly inputHash: string }>`
              select l.example_id, e.input_hash from labels l join judge_examples e on e.id = l.example_id`,
        );
        expect(labels).toEqual([{ exampleId: labelled.id, inputHash: labelled.inputHash }]);
      }),
    ),
);

it.effect(
  "a second judge with nothing changed adds no row, and --fresh adds one for the same input",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { judge, rows } = yield* repository();
        yield* judge();
        const first = yield* rows;
        yield* judge();
        const again = yield* rows;
        expect(again).toEqual(first);
        yield* judge(true);
        const fresh = yield* rows;
        expect(Array.length(fresh)).toBe(2 * Array.length(first));
        Array.forEach(first, (row) => expect(fresh).toContainEqual(row));
        const added = Array.filter(fresh, (row) => !Array.contains(first, row));
        expect(
          Array.sort(
            Array.map(added, ({ inputHash }) => inputHash),
            Order.String,
          ),
        ).toEqual(
          Array.sort(
            Array.map(first, ({ inputHash }) => inputHash),
            Order.String,
          ),
        );
        expect(Array.length(Array.dedupe(Array.map(fresh, ({ call }) => call)))).toBe(
          2 * Array.length(Array.dedupe(Array.map(first, ({ call }) => call))),
        );
      }),
    ),
);

it.effect("a secret in the input is redacted before the row is stored", () =>
  inRepository(
    Effect.gen(function* () {
      const secret = "hunter2hunter2hunter2";
      const { judge, rows } = yield* repository({
        ...FILES,
        ".cairn/spec.md": specWith(`The key is ${secret}.`),
        ".env": `NOTE_KEY=${secret}\n`,
      });
      yield* judge();
      const stored = yield* rows;
      expect(Array.length(stored)).toBeGreaterThan(0);
      Array.forEach(stored, (row) => {
        expect(row.input).not.toContain(secret);
        expect(row.answers).not.toContain(secret);
      });
      expect(
        Array.some(ofSection(stored), ({ input }) => String.includes("[REDACTED:env]")(input)),
      ).toBe(true);
    }),
  ),
);

it.effect("a Redactor that fails leaves no row, says so, and judging goes on", () =>
  inRepository(
    Effect.gen(function* () {
      // A `.env` the Redactor cannot read safely makes it fail closed.
      const { judge, judgments, rows } = yield* repository({
        ...FILES,
        ".env": 'NOTE_KEY="never closed\n',
      });
      yield* judge();
      const stored = yield* rows;
      const written = yield* judgments;
      expect(stored).toEqual([]);
      expect(Array.length(written.judgments)).toBeGreaterThan(0);
      const printed = yield* TestConsole.logLines;
      expect(printed).toContain("example not stored for spec.store size: redaction failed");
    }),
  ),
);

it.effect("two sections with one ID each keep their own example", () =>
  inRepository(
    Effect.gen(function* () {
      const twice = `# Spec {#spec.spec}\n\n## Store {#spec.store}\n\n- Implements: \`prd.store\`\n\nFirst body.\n\n## Store again {#spec.store}\n\n- Implements: \`prd.store\`\n\nSecond body.\n`;
      const { judge, judgments, rows } = yield* repository({ ...FILES, ".cairn/spec.md": twice });
      yield* judge();
      const stored = yield* rows;
      const written = yield* judgments;
      expect(Array.length(stored)).toBe(Array.length(written.judgments));
      const bodies = Array.map(ofSection(stored), ({ input }) => input);
      expect(Array.some(bodies, String.includes("First body."))).toBe(true);
      expect(Array.some(bodies, String.includes("Second body."))).toBe(true);
    }),
  ),
);

it.effect("a draft's title goes through the Redactor before it is kept in the target", () =>
  Effect.gen(function* () {
    const database = yield* Layer.build(
      migrations.pipe(Layer.provideMerge(sqliteClient(":memory:"))),
    );
    const sql = Context.get(database, SqlClient.SqlClient);
    const redactor = Redactor.of({
      redact: (text) =>
        Effect.succeed({ log: String.replaceAll("SECRET", "[REDACTED]")(text), redactions: {} }),
    });
    const examples = yield* ExampleStore.use((store) => Effect.succeed(store)).pipe(
      Effect.provide(
        ExampleStore.layer.pipe(
          Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
          Layer.provide(Layer.succeed(Redactor, redactor)),
        ),
      ),
    );
    const target = { kind: "draft" as const, title: "Rotate the SECRET key" };
    const hash = Sha256Hex.make(String.repeat(64)("a"));
    yield* examples.store(
      [
        {
          action: "none",
          answer: { probability: 0.9 },
          at: yield* DateTime.now,
          inputHash: hash,
          message: "ok",
          question: "faithful",
          round: 1,
          side: [],
          target,
          verdict: "pass",
        },
      ],
      [
        {
          answers: [["faithful", { probability: 0.9 }]],
          call: "call-1",
          hash,
          input: '{"title":"Rotate the SECRET key"}',
          model: "jev",
          provider: "typesafe",
          round: 1,
          side: [],
          target,
          wordings: { faithful: { criteria: null, wording: "Is it faithful?" } },
        },
      ],
    );
    const stored = yield* sql<Row>`select * from judge_examples`;
    expect(Array.map(stored, ({ target: kept }) => kept)).toEqual([
      '{"kind":"draft","title":"Rotate the [REDACTED] key"}',
    ]);
    expect(Array.map(stored, ({ input }) => input)).toEqual([
      '{"title":"Rotate the [REDACTED] key"}',
    ]);
  }).pipe(Effect.scoped),
);

const PLAN_PRD = "# Notes\n\n## Capture\n\nKeep a note.\n";
const PLAN_SPEC =
  "# Spec\n\n## Capture\n\n- Implements: `prd.capture`\n- Files: `src/capture.ts`\n\nKeep a note.\n";
const DRAFT = {
  category: "feature",
  dependsOn: [],
  files: ["src/capture.ts"],
  model: "sonnet",
  prdSections: ["prd.capture"],
  reasoning: "high",
  specSections: ["spec.capture"],
  title: "Add capture",
};

it.effect("prd plan stores the section and task examples, the tasks under their IDs", () =>
  inRepository(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, ".cairn"));
      yield* fs.writeFileString(path.join(root, ".cairn", "prd.md"), PLAN_PRD);
      const database = yield* Layer.build(
        migrations.pipe(Layer.provideMerge(sqliteClient(":memory:"))),
      );
      const sql = Context.get(database, SqlClient.SqlClient);
      const examples = ExampleStore.layer.pipe(
        Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
        Layer.provide(Redactor.layer),
        Layer.provide(MainCheckout.fixed(root)),
      );
      yield* terminalPlan({ respec: false, spec: false, yes: true }).pipe(
        Effect.provide(
          Layer.mergeAll(
            scriptedJudge(),
            examples,
            MainCheckout.fixed(root),
            Git.memory(),
            ConfigProvider.layer(ConfigProvider.fromEnvRecord({})),
            Layer.succeed(
              Planner,
              stubPlanner({
                spec: () => Effect.succeed(PLAN_SPEC),
                tasks: () => Effect.succeed([Schema.decodeUnknownSync(TaskDraft)(DRAFT)]),
              }),
            ),
            scriptedTerminal([]),
          ),
        ),
      );
      const stored = yield* sql<Row>`select * from judge_examples order by at, id`;
      const manifest = yield* fs.readFileString(path.join(root, ".cairn", "manifest.json"));
      const ids = Array.map(decodeManifest(manifest).tasks, ({ id }) => id);
      const targets = Array.dedupe(Array.map(stored, ({ target }) => target));
      expect(targets).toContain(encodeJson({ id: "spec.capture", kind: "section" }));
      Array.forEach(ids, (id) => expect(targets).toContain(encodeJson({ id, kind: "task" })));
      expect(Array.some(targets, (target) => String.includes('"draft"')(target))).toBe(false);
    }),
  ),
);
