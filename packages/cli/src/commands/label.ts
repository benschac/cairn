import { JudgmentTarget, LabelQuestion, labelQuestionOf } from "@prddd/contract";
import type { Judgment, LabelAnswer } from "@prddd/contract";
import { allowedAnswersOf, labelAnswerOf } from "@prddd/core/labels";
import { sectionsOf } from "@prddd/core/sections";
import {
  Array,
  Console,
  DateTime,
  Effect,
  Function,
  Layer,
  Option,
  Order,
  Path,
  Result,
  Schema,
  Struct,
} from "effect";
import { Argument, Command } from "effect/cli";
import { SqlClient, SqlSchema } from "effect/sql";

import { Git } from "../git.ts";
import { layer as gitLayer } from "../git-live.ts";
import { MainCheckout } from "../main-checkout.ts";
import { targetName } from "../print-judgments.ts";
import { checkDatabasePaths, checkedEntry } from "../operations/paths.ts";
import { sqliteClient } from "../trace-store.ts";
import { CAIRN_DIRECTORY, loadJudgments, loadManifest, loadPrd, loadSpec } from "../workspace.ts";

/** `prd label` will not record the label: `reason` says why. Nothing is written then. */
export class LabelRefused extends Schema.TaggedError<
  LabelRefused,
  { readonly brand: unique symbol }
>()("LabelRefused", { reason: Schema.String }) {
  override get message() {
    return this.reason;
  }
}

const refuse = (reason: string) => new LabelRefused({ reason });

const encodeTarget = Schema.encodeEffect(Schema.fromJsonString(JudgmentTarget));
const encodeAnswer = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

/** A `judge_examples` row, as far as a label needs it. */
const Example = Schema.Struct({
  criteria: Schema.String,
  id: Schema.String,
  verdict: Schema.String,
});

/** What `prd label` printed and stored. */
export interface Labelled {
  readonly answer: LabelAnswer;
  readonly example: string;
  readonly verdict: string;
}

/** The target a person names: a task, a spec section or a PRD section of the checkout, or `stack`. */
const targetOf = (
  text: string,
  known: {
    readonly judged: ReadonlyArray<JudgmentTarget>;
    readonly prd: ReadonlyArray<string>;
    readonly spec: ReadonlyArray<string>;
    readonly tasks: ReadonlyArray<string>;
  },
): Option.Option<JudgmentTarget> =>
  text === "stack"
    ? Option.some<JudgmentTarget>({ kind: "stack" })
    : Option.flatMap(
        Option.firstSomeOf([
          // A target with a judgment is known, whichever file it is in.
          Array.findFirst(
            known.judged,
            (target) =>
              target.kind !== "draft" && target.kind !== "file" && targetName(target) === text,
          ),
          Option.liftPredicate(text, (id) => Array.contains(known.tasks, id)).pipe(
            Option.map((id) => ({ id, kind: "task" })),
          ),
          Option.liftPredicate(text, (id) => Array.contains(known.spec, id)).pipe(
            Option.map((id) => ({ id, kind: "section" })),
          ),
          Option.liftPredicate(text, (id) => Array.contains(known.prd, id)).pipe(
            Option.map((id) => ({ id, kind: "prd" })),
          ),
        ]),
        Schema.decodeUnknownOption(JudgmentTarget),
      );

/** The IDs of the sections that have one. */
const idsOf = (sections: ReadonlyArray<{ readonly id?: string | undefined }>) =>
  Array.filterMap(sections, ({ id }) => (id === undefined ? Result.failVoid : Result.succeed(id)));
/** The questions `target` has labelled, for a refusal to list. */
const questionsOf = (target: JudgmentTarget) =>
  Array.filter(LabelQuestion.literals, (question) =>
    Option.isSome(labelQuestionOf(target, question)),
  );

/**
 * `prd label <target> <question> <answer>` (`spec.judging.labels.prd-label`): records a person's
 * answer on the example of the judgment the person was shown, the newest `judge_examples` row of
 * the target and question whose input is the one the current judgment in `judgments.json` records,
 * whether it was a `pass`, a `flag` or `unsure`. The actor is `human:<git user.name>`; labelling
 * the same example and question again replaces that person's own label.
 *
 * It refuses an unknown target or question, an answer the question does not take, a judgment with
 * no stored example for its input and an unset `user.name`, and writes nothing then. It writes only
 * the `labels` table: no file of `.cairn/` is touched.
 */
export const label = Effect.fn("label")(function* (
  targetText: string,
  questionText: string,
  answerText: string,
) {
  const git = yield* Git;
  const path = yield* Path.Path;
  // A plan that is not approved yet has no manifest, or one without its new tasks; its judgments
  // are in `judgments.json` all the same.
  const manifest = yield* loadManifest.pipe(
    Effect.catchTag("MissingFile", () => Effect.succeed({ tasks: [] })),
  );
  const prd = yield* loadPrd;
  const spec = yield* loadSpec;
  const judgments = yield* loadJudgments;
  const shown = Option.match(judgments, { onNone: () => [], onSome: Struct.get("judgments") });
  const target = yield* Effect.fromOption(
    targetOf(targetText, {
      judged: Array.map(shown, Struct.get("target")),
      prd: idsOf(sectionsOf(prd)),
      spec: idsOf(sectionsOf(spec)),
      tasks: Array.map(manifest.tasks, ({ id }) => id),
    }),
  ).pipe(
    Effect.mapError(() =>
      refuse(`${targetText} is not a task, a spec section, a PRD section or stack`),
    ),
  );
  const question = yield* Effect.fromOption(
    Option.flatMap(Schema.decodeUnknownOption(LabelQuestion)(questionText), (named) =>
      Option.map(labelQuestionOf(target, named), ({ answerType }) => ({ answerType, named })),
    ),
  ).pipe(
    Effect.mapError(() =>
      refuse(
        `${questionText} is not a question labelled on ${targetText}; the questions are ${Array.join(questionsOf(target), ", ")}`,
      ),
    ),
  );
  const name = yield* Effect.flatMap(git.userName, (found) =>
    Effect.fromOption(found).pipe(
      Effect.mapError(() =>
        refuse("git user.name is not set; run git config user.name <name> to label as yourself"),
      ),
    ),
  );
  // A yes or no answer needs no example to check. A level or an option is one of those the stored
  // question was asked with, so it is checked once its example is found.
  yield* Effect.fromResult(labelAnswerOf("yesNo", [], answerText)).pipe(
    Effect.mapError(refuse),
    Effect.asVoid,
    Effect.when(Effect.succeed(question.answerType === "yesNo")),
  );
  const sameTarget = Schema.toEquivalence(JudgmentTarget);
  // The judgment the person was shown: the latest round's.
  const current = Array.head(
    Array.sort(
      Array.filter(
        shown,
        (judgment) => judgment.question === question.named && sameTarget(judgment.target, target),
      ),
      Order.flip(Order.mapInput(Order.Number, (judgment: Judgment) => judgment.round)),
    ),
  );
  const refusedNoExample = refuse(
    `${targetText} has no stored example of its ${question.named} judgment. Run prd judge --fresh.`,
  );
  const root = yield* (yield* MainCheckout).root;
  const database = path.join(root, CAIRN_DIRECTORY, "cairn.db");
  // A checkout with no database has stored no example, and refusing must not create one.
  yield* checkDatabasePaths(root);
  const present = yield* checkedEntry(root, path.join(CAIRN_DIRECTORY, "cairn.db"), "File", true);
  yield* Effect.filterOrFail(Effect.succeed(present), Function.identity, () => refusedNoExample);
  const judged = yield* Effect.fromOption(current).pipe(Effect.mapError(() => refusedNoExample));
  const encodedTarget = yield* Effect.orDie(encodeTarget(target));
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const example = yield* SqlSchema.findOneOption({
      Request: Schema.Struct({
        hash: Schema.String,
        question: Schema.String,
        target: Schema.String,
      }),
      Result: Example,
      execute: (request) =>
        sql`select id, criteria, verdict from judge_examples where target = ${request.target} and question = ${request.question} and input_hash = ${request.hash} order by at desc, rowid desc limit 1`,
    })({ hash: judged.inputHash, question: question.named, target: encodedTarget }).pipe(
      // A database from before the examples table has stored none, and is not migrated here.
      Effect.catchTag("SqlError", () => Effect.succeedNone),
      Effect.flatMap((found) =>
        Effect.fromOption(found).pipe(Effect.mapError(() => refusedNoExample)),
      ),
    );
    const criteria = yield* Effect.orDie(decodeJson(example.criteria));
    const answer = yield* Effect.fromResult(
      labelAnswerOf(question.answerType, allowedAnswersOf(criteria), answerText),
    ).pipe(Effect.mapError(refuse));
    const actor = `human:${name}`;
    const now = yield* DateTime.now;
    const encodedAnswer = yield* Effect.orDie(encodeAnswer(answer));
    yield* SqlSchema.void({
      Request: Schema.Struct({
        actor: Schema.String,
        answer: Schema.String,
        at: Schema.String,
        example: Schema.String,
        id: Schema.String,
        question: Schema.String,
      }),
      execute: (row) =>
        sql`insert into labels (id, example_id, question, answer, actor, at) values (${row.id}, ${row.example}, ${row.question}, ${row.answer}, ${row.actor}, ${row.at}) on conflict (example_id, question, actor) do update set answer = excluded.answer, at = excluded.at`,
    })({
      actor,
      answer: encodedAnswer,
      at: DateTime.formatIso(now),
      example: example.id,
      id: `${example.id}:${question.named}:${actor}`,
      question: question.named,
    });
    yield* Console.log(
      `labelled ${targetText} ${question.named} ${answerText} (example ${example.id}, judged ${example.verdict})`,
    );
    return { answer, example: example.id, verdict: example.verdict } satisfies Labelled;
  }).pipe(
    Effect.provide(sqliteClient(database)),
    Effect.catchTag(["SqlError", "SchemaError"], Effect.die),
  );
});

export const labelCommand = Command.make(
  "label",
  {
    target: Argument.String("target").pipe(
      Argument.withDescription("A spec section ID, a task ID, a PRD section ID or stack"),
    ),
    question: Argument.String("question").pipe(
      Argument.withDescription("The judged question to answer, such as size or faithful"),
    ),
    answer: Argument.String("answer").pipe(
      Argument.withDescription("yes or no, a level such as too_large, or an option name"),
    ),
  },
  ({ answer, question, target }) =>
    label(target, question, answer).pipe(
      Effect.asVoid,
      Effect.provide(
        Layer.unwrap(
          Effect.gen(function* () {
            const root = yield* (yield* MainCheckout).root;
            return gitLayer(root);
          }),
        ),
      ),
    ),
).pipe(
  Command.withDescription("Record your answer to a judged question, as a label on its example"),
);
