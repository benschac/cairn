import { JudgmentTarget } from "@prddd/contract";
import type { Judgment } from "@prddd/contract";
import {
  Array,
  Console,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Order,
  Record,
  Result,
  Schema,
  Struct,
} from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import type { AskedRequest } from "./judge.ts";
import { OperationContext } from "./operations/run.ts";
import { targetName } from "./print-judgments.ts";
import { Redactor } from "./redactor.ts";

/** A `judge_examples` row as the insert takes it (`spec.judging.labels.example-store`): every column is text. */
const ExampleRow = Schema.Struct({
  answers: Schema.String,
  at: Schema.String,
  call: Schema.String,
  criteria: Schema.String,
  id: Schema.String,
  input: Schema.String,
  inputHash: Schema.String,
  model: Schema.String,
  provider: Schema.String,
  question: Schema.String,
  side: Schema.String,
  sideKey: Schema.String,
  target: Schema.String,
  verdict: Schema.String,
  wording: Schema.String,
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeTarget = Schema.encodeEffect(Schema.fromJsonString(JudgmentTarget));

/**
 * The request that answered `judgment`: the same target, round and question, and among those the
 * one with its input hash. A task's judgment from a plan has the hash `prd judge` computes, which
 * differs from the one the request was asked under, so without an exact match the first answers.
 */
const requestOf = (asked: ReadonlyArray<AskedRequest>, judgment: Judgment) => {
  const answering = Array.filter(
    asked,
    (request) =>
      request.round === judgment.round &&
      request.target.kind === judgment.target.kind &&
      targetName(request.target) === targetName(judgment.target) &&
      Array.some(request.answers, ([question]) => question === judgment.question),
  );
  return Option.orElse(
    Array.findFirst(answering, (request) => request.hash === judgment.inputHash),
    () => Array.head(answering),
  );
};

/**
 * What a request keeps of its input and its answers, the side answers included, once they have
 * gone through the `Redactor`; none when redaction fails, since an example is then not stored.
 */
interface Redacted {
  readonly answers: string;
  readonly input: string;
  /** The target, whose draft title is free text. */
  readonly target: string;
}

/** `text` as the `Redactor` leaves it. */
const cleaned = (redactor: (typeof Redactor)["Service"], text: string) =>
  Effect.map(redactor.redact(text, "json"), ({ log }) => log);

const redactedOf = (redactor: (typeof Redactor)["Service"], request: AskedRequest) =>
  Effect.gen(function* () {
    // Every decision of the request, a side question's named as it was asked: `side.<question>.<id>`.
    const answers = yield* encodeJson(
      Array.appendAll(
        Array.map(request.answers, ([question, answer]) => ({ answer, question })),
        Array.map(request.side, ({ answer, id, question }) => ({
          answer,
          question: `side.${question}.${id}`,
        })),
      ),
    );
    const target = yield* encodeTarget(request.target);
    return yield* Effect.option(
      Effect.all({
        answers: cleaned(redactor, answers),
        input: cleaned(redactor, request.input),
        target: cleaned(redactor, target),
      }),
    );
  });

/** The wording hashes of a judgment's side answers, sorted and joined: the `side_key` of its row. */
const sideKeyOf = (judgment: Judgment) =>
  Array.join(Array.sort(Array.map(judgment.side, Struct.get("wordingHash")), Order.String), ",");

/**
 * Stores the examples of `asked` that `judgments` answered (`spec.judging.labels.example-store`): one
 * row per judgment of a question that was asked, which was never updated after, so a label stays
 * on the version of its target that was judged. A judgment with no request, as one kept from an
 * earlier run, adds no row, and a response written twice adds nothing. Run it before a person is
 * shown the judgments.
 *
 * `input`, `answers` and `side` go through the `Redactor`, which fails closed: an example whose
 * redaction fails is not stored, and the run says so.
 */
export class ExampleStore extends Context.Service<
  ExampleStore,
  {
    readonly store: (
      judgments: ReadonlyArray<Judgment>,
      asked: ReadonlyArray<AskedRequest>,
    ) => Effect.Effect<void>;
  }
>()("@prddd/cli/ExampleStore") {
  /** The store on whichever `SqlClient` the environment provides, once its migrations have run. */
  static readonly layer = Layer.effect(
    ExampleStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const redactor = yield* Redactor;
      const insert = SqlSchema.void({
        Request: ExampleRow,
        execute: (row) => sql`insert into judge_examples ${sql.insert(row)} on conflict do nothing`,
      });
      const store = Effect.fn("ExampleStore.store")(function* (
        judgments: ReadonlyArray<Judgment>,
        asked: ReadonlyArray<AskedRequest>,
      ) {
        const answered = Array.filterMap(judgments, (judgment) =>
          Option.match(requestOf(asked, judgment), {
            onNone: () => Result.failVoid,
            onSome: (request) => Result.succeed({ judgment, request }),
          }),
        );
        const requests = Array.dedupeWith(
          Array.map(answered, ({ request }) => request),
          (a: AskedRequest, b: AskedRequest) => a.call === b.call,
        );
        const entries = yield* Effect.forEach(requests, (request) =>
          Effect.map(
            redactedOf(redactor, request),
            (redacted) => [request.call, redacted] as const,
          ),
        );
        const redactions = Record.fromEntries(entries);
        const rows = yield* Effect.forEach(answered, ({ judgment, request }) =>
          Option.match(Option.flatten(Record.get(redactions, request.call)), {
            onNone: () =>
              Console.log(
                `example not stored for ${targetName(judgment.target)} ${judgment.question}: redaction failed`,
              ).pipe(Effect.as(Option.none<typeof ExampleRow.Type>())),
            onSome: (redacted: Redacted) =>
              Effect.gen(function* () {
                const words = Record.get(request.wordings, judgment.question);
                // No side answers is the same text for every row, with nothing to redact.
                const side = Array.isReadonlyArrayEmpty(judgment.side)
                  ? Option.some("[]")
                  : yield* Effect.option(
                      Effect.flatMap(encodeJson(judgment.side), (text) => cleaned(redactor, text)),
                    );
                if (Option.isNone(side)) {
                  yield* Console.log(
                    `example not stored for ${targetName(judgment.target)} ${judgment.question}: redaction failed`,
                  );
                  return Option.none<typeof ExampleRow.Type>();
                }
                return Option.some({
                  answers: redacted.answers,
                  at: DateTime.formatIso(judgment.at),
                  call: request.call,
                  criteria: yield* encodeJson(
                    Option.match(words, { onNone: () => null, onSome: (found) => found.criteria }),
                  ),
                  id: `${request.call}:${judgment.question}`,
                  input: redacted.input,
                  inputHash: judgment.inputHash,
                  model: request.model,
                  provider: request.provider,
                  question: judgment.question,
                  side: side.value,
                  sideKey: sideKeyOf(judgment),
                  target: redacted.target,
                  verdict: judgment.verdict,
                  wording: yield* encodeJson(
                    Option.match(words, { onNone: () => null, onSome: (found) => found.wording }),
                  ),
                });
              }),
          }),
        );
        yield* Effect.forEach(Array.getSomes(rows), insert, { discard: true }).pipe(
          sql.withTransaction,
        );
      });
      return ExampleStore.of({
        // A database that cannot be written is not a judging failure the run can go on past.
        store: (judgments, asked) => Effect.orDie(store(judgments, asked)),
      });
    }),
  );

  /**
   * `layer` on the database of the running operation, which `runOperation` has opened and migrated,
   * and none outside an operation: the callers ask for the store with `serviceOption`.
   */
  static readonly inOperation = Layer.unwrap(
    Effect.map(Effect.serviceOption(OperationContext), (context) =>
      Option.match(context, {
        onNone: () => Layer.empty,
        onSome: ({ database }) =>
          ExampleStore.layer.pipe(
            Layer.provide(Layer.effect(SqlClient.SqlClient, database)),
            Layer.provide(Redactor.layer),
          ),
      }),
    ),
  );
}

/**
 * Stores the examples behind `judgments` when the run has an `ExampleStore`: `prd plan` and
 * `prd judge` provide one, and a caller with no database has none.
 */
export const storeExamples = (
  judgments: ReadonlyArray<Judgment>,
  asked: ReadonlyArray<AskedRequest>,
) =>
  Effect.flatMap(Effect.serviceOption(ExampleStore), (found) =>
    Option.match(found, {
      onNone: () => Effect.void,
      onSome: (examples) => examples.store(judgments, asked),
    }),
  );
