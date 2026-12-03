import { LabelledExample, StatusEvent } from "@prddd/contract";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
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

import { label } from "../src/commands/label.ts";
import { commands } from "../src/commands/index.ts";
import { exportLabels } from "../src/commands/labels.ts";
import { Git } from "../src/git.ts";
import { MainCheckout } from "../src/main-checkout.ts";
import { judgeOperation } from "../src/operations/judge.ts";
import { runOperation } from "../src/operations/run.ts";
import { Redactor, RedactionSourceError } from "../src/redactor.ts";
import { migrations, sqliteClient } from "../src/trace-store.ts";
import { scriptedJudge } from "./scripted-judge.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeEvent = Schema.encodeSync(Schema.fromJsonString(StatusEvent));
const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(LabelledExample));

const PRD = "# Product {#prd.product}\n\n## Saved views {#prd.saved-views}\n";
const specWith = (body: string) =>
  `# Spec {#spec.spec}\n\n## Persist {#spec.saved-views.persist}\n\n- Implements: \`prd.saved-views\`\n\n${body}\n`;
const manifest = encodeJson({
  baseBranch: "main",
  feature: "product",
  tasks: [
    {
      branch: "cairn-mvp/03-persist",
      commits: [],
      dependsOn: [],
      files: ["src/persist.ts"],
      humanGate: { reasons: [], required: false },
      id: "t3",
      model: "sonnet",
      parent: null,
      prdSections: ["prd.saved-views"],
      reasoning: "high",
      sessions: [],
      specSections: ["spec.saved-views.persist"],
      status: "pending",
      title: "Persist views",
      worktree: null,
    },
  ],
  version: 1,
});

/** A temporary main checkout in which `prd judge`, `prd label` and `prd labels export` run. */
const repository = (body = "Keep every saved view in one file on disk.") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const put = (name: string, content: string) =>
      fs
        .makeDirectory(path.dirname(path.join(root, name)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(root, name), content)));
    yield* Effect.forEach(
      Record.toEntries({
        ".cairn/manifest.json": manifest,
        ".cairn/prd.md": PRD,
        ".cairn/spec.md": specWith(body),
      }),
      ([name, content]) => put(name, content),
    );
    const checkout = MainCheckout.fixed(root);
    const judge = (fresh = false) =>
      runOperation(judgeOperation, { fresh, strict: false }).pipe(
        Effect.provide(Layer.mergeAll(scriptedJudge({}), checkout)),
      );
    const labelAs = (target: string, question: string, answer: string, user = "Ada") =>
      label(target, question, answer).pipe(
        Effect.provide(Layer.mergeAll(checkout, Git.memory("main", Option.some(user)))),
      );
    const exportTo = (out: Option.Option<string> = Option.none()) =>
      exportLabels(out).pipe(Effect.provide(Redactor.layer.pipe(Layer.provideMerge(checkout))));
    const query = <A>(run: (sql: SqlClient.SqlClient) => Effect.Effect<A, unknown>) =>
      SqlClient.SqlClient.use(run).pipe(
        Effect.provide(
          migrations.pipe(Layer.provideMerge(sqliteClient(path.join(root, ".cairn", "cairn.db")))),
        ),
        Effect.orDie,
      );
    /** The lines `.cairn/labels.jsonl` holds, each decoded. */
    const exported = Effect.gen(function* () {
      const text = yield* fs.readFileString(path.join(root, ".cairn", "labels.jsonl"));
      return {
        examples: Array.map(Array.filter(String.split("\n")(text), String.isNonEmpty), (line) =>
          decodeLine(line),
        ),
        text,
      };
    });
    return { exportTo, exported, judge, labelAs, put, query, root };
  }).pipe(Effect.orDie);

const inRepository = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer));

it.effect(
  "prd label spec.saved-views.persist faithful no, then prd labels export, writes that example with that label (proves prd.cli.label#v1)",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, exported, judge, labelAs, root } = yield* repository();
        yield* judge();
        yield* labelAs("spec.saved-views.persist", "faithful", "no");
        const result = yield* exportTo();
        const { examples } = yield* exported;
        expect(result.examples).toBe(1);
        expect(
          Array.map(examples, ({ target, question, labels }) => ({
            answers: Array.map(labels, ({ answer }) => answer),
            question: question.name,
            target,
          })),
        ).toEqual([
          {
            answers: [{ type: "yesNo", value: "no" }],
            question: "faithful",
            target: { id: "spec.saved-views.persist", kind: "section" },
          },
        ]);
        expect(examples[0]?.question.answerType).toBe("yesNo");
        expect(examples[0]?.input).toBeDefined();
        const printed = yield* TestConsole.logLines;
        expect(printed).toContain(`wrote ${root}/.cairn/labels.jsonl (1 examples)`);
      }),
    ),
);

it.effect(
  "every line of an export of three labelled examples decodes as one LabelledExample (proves prd.judging-the-plan.labels.export#v1)",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, exported, judge, labelAs } = yield* repository();
        yield* judge();
        yield* labelAs("spec.saved-views.persist", "faithful", "yes");
        yield* labelAs("spec.saved-views.persist", "inScope", "no");
        yield* labelAs("t3", "size", "right");
        yield* exportTo();
        const { examples, text } = yield* exported;
        expect(Array.length(String.split("\n")(String.trimEnd(text)))).toBe(3);
        expect(Array.length(examples)).toBe(3);
        expect(Array.map(examples, ({ version }) => version)).toEqual([1, 1, 1]);
        expect(Array.every(examples, ({ labels }) => Array.isReadonlyArrayNonEmpty(labels))).toBe(
          true,
        );
      }),
    ),
);

it.effect("an example with no label is not exported, and the file is still written", () =>
  inRepository(
    Effect.gen(function* () {
      const { exportTo, exported, judge, labelAs } = yield* repository();
      yield* judge();
      const none = yield* exportTo();
      expect(none.examples).toBe(0);
      expect((yield* exported).text).toBe("");
      yield* labelAs("t3", "size", "right");
      const one = yield* exportTo();
      expect(one.examples).toBe(1);
    }),
  ),
);

it.effect("a checkout with no database exports no example and creates no database", () =>
  inRepository(
    Effect.gen(function* () {
      const { exportTo, exported, root } = yield* repository();
      const result = yield* exportTo();
      expect(result.examples).toBe(0);
      expect((yield* exported).text).toBe("");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const created = yield* fs.exists(path.join(root, ".cairn", "cairn.db"));
      expect(created).toBe(false);
    }),
  ),
);

it.effect("--out names the file written, replacing what it held", () =>
  inRepository(
    Effect.gen(function* () {
      const { exportTo, judge, labelAs, root } = yield* repository();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const target = path.join(root, "exports", "labels.jsonl");
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, "old\n");
      yield* judge();
      yield* labelAs("t3", "size", "right");
      const result = yield* exportTo(Option.some(target));
      expect(result.path).toBe(target);
      const text = yield* fs.readFileString(target);
      expect(Array.length(Array.filter(String.split("\n")(text), String.isNonEmpty))).toBe(1);
      expect(text).not.toContain("old");
    }),
  ),
);

it.effect(
  "an example whose judged input held an API key exports with the key redacted (proves prd.judging-the-plan.labels.export#v2)",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, exported, judge, labelAs } = yield* repository(
          "Call the API with sk-ant-api03-AbCdEf0123456789 from the settings file.",
        );
        yield* judge();
        yield* labelAs("spec.saved-views.persist", "faithful", "yes");
        yield* exportTo();
        const { text } = yield* exported;
        expect(text).toContain("[REDACTED:anthropic]");
        expect(text).not.toContain("AbCdEf0123456789");
      }),
    ),
);

it.effect("a secret added to .env since the example was stored is redacted on export", () =>
  inRepository(
    Effect.gen(function* () {
      const { exportTo, exported, judge, labelAs, put } = yield* repository(
        "Keep the token hunter2-hunter2 out of the saved view.",
      );
      yield* judge();
      yield* labelAs("spec.saved-views.persist", "faithful", "yes");
      yield* put(".env", "VIEW_TOKEN=hunter2-hunter2\n");
      yield* exportTo();
      const { text } = yield* exported;
      expect(text).not.toContain("hunter2");
      expect(text).toContain("[REDACTED:env]");
    }),
  ),
);

it.effect("a redaction error fails the command and writes no file", () =>
  inRepository(
    Effect.gen(function* () {
      const { exportTo, judge, labelAs, put, root } = yield* repository();
      yield* judge();
      yield* labelAs("t3", "size", "right");
      // A .env the Redactor cannot read safely makes it fail closed.
      yield* put(".env", 'NOTE_KEY="never closed\n');
      const failed = yield* Effect.flip(exportTo());
      expect(Schema.is(RedactionSourceError)(failed)).toBe(true);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const written = yield* fs.exists(path.join(root, ".cairn", "labels.jsonl"));
      expect(written).toBe(false);
    }),
  ),
);

it.effect(
  "a person's label on task t3's size shows the question, target, answer, source, actor and time (proves prd.judging-the-plan.labels.record#v1)",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, exported, judge, labelAs } = yield* repository();
        yield* judge();
        yield* labelAs("t3", "size", "too_large");
        yield* exportTo();
        const { examples } = yield* exported;
        const [line] = examples;
        expect(line?.question).toMatchObject({ answerType: "level", judged: "size", name: "size" });
        expect(line?.target).toEqual({ id: "t3", kind: "task" });
        expect(line?.disputed).toBe(false);
        expect(line?.labels).toHaveLength(1);
        expect(line?.labels[0]).toMatchObject({
          actor: "human:Ada",
          answer: { type: "level", value: "too_large" },
          question: "size",
          reason: null,
          source: "person",
          target: { id: "t3", kind: "task" },
        });
        expect(line?.labels[0].at).toBeDefined();
      }),
    ),
);

it.effect("two people who disagree are exported as a disputed example holding both labels", () =>
  inRepository(
    Effect.gen(function* () {
      const { exportTo, exported, judge, labelAs } = yield* repository();
      yield* judge();
      yield* labelAs("t3", "size", "right");
      yield* labelAs("t3", "size", "too_large", "Grace");
      yield* exportTo();
      const { examples } = yield* exported;
      expect(Array.map(examples, ({ disputed }) => disputed)).toEqual([true]);
      expect(Array.map(examples[0]?.labels ?? [], ({ actor }) => actor)).toEqual([
        "human:Ada",
        "human:Grace",
      ]);
    }),
  ),
);

it.effect(
  "an outcome label is exported when no person labelled, and a person's label replaces it",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, exported, judge, labelAs, put } = yield* repository();
        yield* judge();
        // The task ran after it was judged, and verified on its first attempt.
        yield* put(
          ".cairn/events.jsonl",
          `${Array.join(
            Array.map(
              [
                {
                  model: "sonnet",
                  reasoning: "high",
                  status: "running",
                  taskId: "t3",
                  ts: "2099-01-01T00:00:00.000Z",
                },
                { status: "done", taskId: "t3", ts: "2099-01-01T00:01:00.000Z" },
              ] as const,
              (event) => encodeEvent(Schema.decodeUnknownSync(StatusEvent)(event)),
            ),
            "\n",
          )}\n`,
        );
        yield* exportTo();
        const outcome = (yield* exported).examples;
        expect(
          Array.sort(
            Array.map(outcome, ({ question }) => question.name),
            Order.String,
          ),
        ).toEqual(["model", "reasoning", "size"]);
        expect(
          Array.every(
            outcome,
            ({ labels }) => labels[0].source === "outcome" && labels[0].actor === "outcome",
          ),
        ).toBe(true);
        yield* labelAs("t3", "size", "too_large");
        yield* exportTo();
        const sized = Array.findFirst(
          (yield* exported).examples,
          ({ question }) => question.name === "size",
        );
        expect(
          Option.map(sized, ({ labels }) => Array.map(labels, ({ source }) => source)),
        ).toEqual(Option.some(["person"]));
      }),
    ),
);

/** One side answer to a question worded `wording`, as the example store will write it. */
const sideAnswers = (hash: string, wording: string) =>
  encodeJson([
    { answer: { probability: 0.8 }, id: "no-extra-command", wording, wordingHash: hash },
  ]);

it.effect(
  "two labelled examples of one section judged before and after a side question was reworded export under two wording hashes",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, exported, judge, query } = yield* repository();
        yield* judge();
        const first = String.repeat(64)("a");
        const second = String.repeat(64)("b");
        // Side answers are not recorded by the judge yet, so the rows are written as they will be.
        yield* query((sql) =>
          Effect.gen(function* () {
            yield* sql`update judge_examples set side = ${sideAnswers(first, "it adds no command")} where question = 'faithful' and target like '%spec.saved-views.persist%'`;
            yield* sql`insert into judge_examples (id, call, target, question, input_hash, input, answers, side, side_key, wording, criteria, provider, model, verdict, at)
            select id || '-again', call || '-again', target, question, input_hash, input, answers, ${sideAnswers(second, "it adds no command, flag or setting")}, side_key, wording, criteria, provider, model, verdict, '2099-01-01T00:00:00.000Z'
            from judge_examples where question = 'faithful' and target like '%spec.saved-views.persist%'`;
            yield* sql`insert into labels (id, example_id, question, answer, actor, at)
            select id || ':l', id, 'faithful', '{"type":"yesNo","value":"yes"}', 'human:Ada', at from judge_examples where question = 'faithful' and target like '%spec.saved-views.persist%'`;
          }),
        );
        yield* exportTo();
        const { examples } = yield* exported;
        expect(
          Array.map(examples, ({ side: answered }) =>
            Array.map(answered, ({ wordingHash }) => wordingHash),
          ),
        ).toEqual([[first], [second]]);
      }),
    ),
);

it.effect("--out naming the database is refused, and the database is left as it is", () =>
  inRepository(
    Effect.gen(function* () {
      const { exportTo, judge, labelAs, root } = yield* repository();
      yield* judge();
      yield* labelAs("t3", "size", "right");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const database = path.join(root, ".cairn", "cairn.db");
      const before = yield* fs.readFile(database);
      const refused = yield* Effect.flip(exportTo(Option.some(database)));
      expect(refused.message).toContain("is the database");
      const after = yield* fs.readFile(database);
      expect(after).toEqual(before);
    }),
  ),
);

it.effect(
  "a redaction that rewrites a field the line needs fails the command and writes no file",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, judge, labelAs, put, root } = yield* repository();
        yield* judge();
        yield* labelAs("t3", "size", "right");
        // The question's name is now a denied word, so redaction would replace it in every line.
        yield* put(".cairn/config.json", encodeJson({ redact: { deny: ["size"] } }));
        const refused = yield* Effect.flip(exportTo());
        expect(refused.message).toContain("no longer a labelled example");
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const written = yield* fs.exists(path.join(root, ".cairn", "labels.jsonl"));
        expect(written).toBe(false);
      }),
    ),
);

it.effect(
  "a stored target the redactor rewrote does not stop the other examples being exported",
  () =>
    inRepository(
      Effect.gen(function* () {
        const { exportTo, exported, judge, labelAs, query } = yield* repository();
        yield* judge();
        yield* labelAs("t3", "size", "right");
        yield* query(
          (sql) =>
            sql`update judge_examples set target = '{"id":"spec.[REDACTED:anthropic]","kind":"section"}' where question = 'inScope'`,
        );
        const result = yield* exportTo();
        expect(result.examples).toBe(1);
        expect(Array.map((yield* exported).examples, ({ target }) => target)).toEqual([
          { id: "t3", kind: "task" },
        ]);
      }),
    ),
);

it("prd has a labels command", () => {
  expect(Array.some(commands, (command) => command.name === "labels")).toBe(true);
});
