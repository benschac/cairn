import { Label, LabelledExample, JudgmentTarget, labelQuestionOf } from "@prddd/contract";
import { attemptsOf } from "@prddd/core/attempts";
import { effectiveLabelsOf } from "@prddd/core/labels";
import { outcomeLabelsOf } from "@prddd/core/outcome-labels";
import {
  Array,
  Console,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Predicate,
  Record,
  Result,
  Schema,
  String,
  Struct,
} from "effect";
import { Command, Flag } from "effect/cli";
import { SqlClient, SqlSchema } from "effect/sql";

import { replaceFile } from "../atomic-write.ts";
import { MainCheckout } from "../main-checkout.ts";
import { checkDatabasePaths, checkedEntry } from "../operations/paths.ts";
import { Redactor } from "../redactor.ts";
import { migrations, sqliteClient } from "../trace-store.ts";
import { CAIRN_DIRECTORY, loadConfig, loadEvents, loadManifest } from "../workspace.ts";

/** The file `prd labels export` writes without `--out`: it holds PRD and spec text, so git ignores it. */
export const DEFAULT_LABELS_FILE = `${CAIRN_DIRECTORY}/labels.jsonl`;

const Json = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeEffect(Json);
const encodeTarget = Schema.encodeEffect(JudgmentTarget);
const encodeLine = Schema.encodeEffect(Schema.fromJsonString(LabelledExample));

/** A `judge_examples` row as the export reads it: its text columns decoded. */
const ExampleRow = Schema.Struct({
  answers: Json,
  at: Schema.DateTimeUtcFromString,
  criteria: Json,
  id: Schema.String,
  input: Json,
  model: Schema.String,
  provider: Schema.String,
  question: LabelledExample.fields.question.fields.name,
  side: Schema.fromJsonString(LabelledExample.fields.side),
  target: Schema.String,
  verdict: LabelledExample.fields.verdict,
  wording: Json,
});

/** A `labels` row, with the answer left as the JSON it is stored as. */
const LabelRow = Schema.Struct({
  actor: Schema.String,
  answer: Json,
  at: Schema.String,
  exampleId: Schema.String,
  question: Schema.String,
});

/** What `prd labels export` wrote. */
export interface ExportedLabels {
  readonly examples: number;
  readonly path: string;
}

/** A question's wording or criteria as a string: a string as it is, none as empty, else its JSON. */
const textOf = (value: unknown) =>
  Predicate.isString(value)
    ? Effect.succeed(value)
    : Predicate.isNullish(value)
      ? Effect.succeed("")
      : Effect.orDie(encodeJson(value));

/** `prd labels export` will not write: `reason` says why. Nothing is written then. */
export class LabelsExportRefused extends Schema.TaggedError<
  LabelsExportRefused,
  { readonly brand: unique symbol }
>()("LabelsExportRefused", { reason: Schema.String }) {
  override get message() {
    return this.reason;
  }
}

const decodeTarget = Schema.decodeUnknownOption(Schema.fromJsonString(JudgmentTarget));
const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(LabelledExample));
/** The files of a SQLite database: the export never replaces one. */
const DATABASE_FILES = ["cairn.db", "cairn.db-wal", "cairn.db-shm", "cairn.db-journal"];

const byAt = Order.mapInput(DateTime.Order, ({ at }: { readonly at: DateTime.Utc }) => at);

/**
 * `prd labels export [--out <file>]` (`spec.judging.labels.export`): writes JSON Lines, one example
 * that has an effective label on each line. The file is `.cairn/labels.jsonl` unless `--out` names
 * another, and it is replaced whole.
 *
 * A label is effective as `effectiveLabelsOf` says: every person's label from the `labels` table,
 * or else the outcome labels the tasks' attempts give. The whole file goes through the `Redactor`
 * before it is written, so a secret added since an example was stored is caught too, and a
 * redaction error fails the command with no file written.
 */
export const exportLabels = Effect.fn("labels.export")(function* (out: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const redactor = yield* Redactor;
  const root = yield* (yield* MainCheckout).root;
  const database = path.join(root, CAIRN_DIRECTORY, "cairn.db");
  const destination = path.resolve(
    Option.getOrElse(out, () => path.join(root, DEFAULT_LABELS_FILE)),
  );
  // Replacing the database with JSON Lines would destroy every example and label in it.
  yield* Effect.filterOrFail(
    Effect.succeed(destination),
    (file) =>
      !Array.some(DATABASE_FILES, (name) => file === path.join(root, CAIRN_DIRECTORY, name)),
    () =>
      new LabelsExportRefused({
        reason: `${destination} is the database: choose another file with --out`,
      }),
  );
  // A checkout with no database has stored no example, and exporting must not create one.
  yield* checkDatabasePaths(root);
  const present = yield* checkedEntry(root, path.join(CAIRN_DIRECTORY, "cairn.db"), "File", true);
  const manifest = yield* loadManifest.pipe(
    Effect.catchTag("MissingFile", () => Effect.succeed({ tasks: [] })),
  );
  const config = yield* loadConfig;
  const events = yield* loadEvents;
  const stored = present
    ? yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const examples = yield* SqlSchema.findAll({
          Request: Schema.Void,
          Result: ExampleRow,
          execute: () =>
            sql`select id, target, question, input, answers, side, wording, criteria, provider, model, verdict, at from judge_examples order by at, rowid`,
        })(undefined);
        const labels = yield* SqlSchema.findAll({
          Request: Schema.Void,
          Result: LabelRow,
          execute: () =>
            sql`select example_id, question, answer, actor, at from labels order by rowid`,
        })(undefined);
        // A target the redactor rewrote no longer decodes. It cannot hold a label, so its row is not exported.
        return {
          examples: Array.filterMap(examples, (row) =>
            Option.match(decodeTarget(row.target), {
              onNone: () => Result.failVoid,
              onSome: (target) => Result.succeed(Struct.evolve(row, { target: () => target })),
            }),
          ),
          labels,
        };
      }).pipe(
        Effect.provide(migrations.pipe(Layer.provideMerge(sqliteClient(database)))),
        Effect.catchTag(["SqlError", "SchemaError"], Effect.die),
      )
    : { examples: [], labels: [] };
  const targetsOf = Record.fromEntries(
    Array.map(stored.examples, ({ id, target }) => [id, target] as const),
  );
  // Only a person's label is stored. An outcome label is derived from the attempts each time.
  const personLabels = yield* Effect.forEach(
    // A label whose example is not among those read has nothing to label here.
    Array.filter(
      stored.labels,
      ({ actor, exampleId }) =>
        String.startsWith("human:")(actor) && Record.has(targetsOf, exampleId),
    ),
    (row) =>
      Effect.gen(function* () {
        const target = yield* Effect.fromOption(Record.get(targetsOf, row.exampleId));
        return yield* Schema.decodeUnknownEffect(Label)({
          actor: row.actor,
          answer: row.answer,
          at: row.at,
          example: row.exampleId,
          question: row.question,
          reason: null,
          source: "person",
          target: yield* encodeTarget(target),
        });
      }).pipe(Effect.orDie),
  );
  const outcomeLabels = outcomeLabelsOf(
    manifest.tasks,
    attemptsOf(events, config.routing.catalog, config),
    Array.map(stored.examples, ({ at, id, question, target }) => ({ at, id, question, target })),
    events,
  );
  const effective = effectiveLabelsOf(stored.examples, personLabels, outcomeLabels);
  const lines = yield* Effect.forEach(Array.sort(stored.examples, byAt), (example) =>
    Effect.gen(function* () {
      const mine = Array.filter(effective, ({ example: id }) => id === example.id);
      const labels = Array.flatMap(mine, Struct.get("labels"));
      const answerType = Option.map(
        labelQuestionOf(example.target, example.question),
        Struct.get("answerType"),
      );
      if (!Array.isReadonlyArrayNonEmpty(labels) || Option.isNone(answerType))
        return Option.none<string>();
      const criteria = yield* textOf(example.criteria);
      const wording = yield* textOf(example.wording);
      const line = yield* Effect.orDie(
        encodeLine({
          answers: example.answers,
          at: example.at,
          disputed: Array.some(mine, Struct.get("disputed")),
          example: example.id,
          input: example.input,
          labels,
          model: example.model,
          provider: example.provider,
          question: {
            answerType: answerType.value,
            criteria,
            judged: example.question,
            name: example.question,
            wording,
          },
          side: example.side,
          target: example.target,
          verdict: example.verdict,
          version: 1,
        }),
      );
      return Option.some(line);
    }),
  );
  const written = Array.getSomes(lines);
  const text = Array.match(written, {
    onEmpty: () => "",
    onNonEmpty: (all) => `${Array.join(all, "\n")}\n`,
  });
  // A redaction error fails here, before anything is written.
  const redacted = yield* redactor.redact(text, "jsonl");
  // Redaction can rewrite a field a line needs: a line that no longer decodes fails the command.
  yield* Effect.forEach(
    Array.filter(String.split("\n")(redacted.log), String.isNonEmpty),
    (line) =>
      decodeLine(line).pipe(
        Effect.mapError(
          () =>
            new LabelsExportRefused({
              reason:
                "redaction changed an example so that it is no longer a labelled example; nothing was written",
            }),
        ),
      ),
    { discard: true },
  );
  yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
  yield* replaceFile(destination, redacted.log);
  yield* Console.log(`wrote ${destination} (${Array.length(written)} examples)`);
  return { examples: Array.length(written), path: destination } satisfies ExportedLabels;
});

const exportCommand = Command.make(
  "export",
  {
    out: Flag.String("out").pipe(
      Flag.withDescription("The file to write; default .cairn/labels.jsonl"),
      Flag.optional,
    ),
  },
  ({ out }) => exportLabels(out).pipe(Effect.asVoid, Effect.provide(Redactor.layer)),
).pipe(Command.withDescription("Write every labelled example, redacted, as JSON Lines"));

export const labelsCommand = Command.make("labels").pipe(
  Command.withDescription("Work with the labels people and outcomes give to judged examples"),
  Command.withSubcommands([exportCommand]),
);
