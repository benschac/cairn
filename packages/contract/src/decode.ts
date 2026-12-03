import { Array, Option, Order, Result, Schema, SchemaIssue, String, pipe } from "effect";

/**
 * Why a file in `.cairn/` did not decode: the file, the line when the file has lines (a line of
 * `events.jsonl`), and the field path, dot-separated and empty for the whole value.
 */
export class DecodeError extends Schema.TaggedError<
  DecodeError,
  { readonly brand: unique symbol }
>()("DecodeError", {
  file: Schema.String,
  line: Schema.Option(Schema.Int),
  path: Schema.String,
  message: Schema.String,
}) {}

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

/** Where a decode was read from: the file, and the line when it came from one line of it. */
export interface DecodeSource {
  readonly file: string;
  readonly line?: number;
}

/** The first refusal in a schema error, as a `DecodeError` naming where the input was read from. */
export const decodeErrorOf = (source: DecodeSource, error: Schema.SchemaError): DecodeError => {
  const issue = pipe(
    formatIssue(error.issue).issues,
    Array.sortWith((found) => found.path?.length ?? 0, Order.flip(Order.Number)),
    Array.head,
    Option.getOrElse(() => ({ message: error.message, path: [] as ReadonlyArray<unknown> })),
  );
  return new DecodeError({
    file: source.file,
  line: pipe(Option.fromUndefinedOr(source.line), Option.filter(Schema.is(Schema.Int.check(Schema.isGreaterThan(0))))),
    path: Array.join(
      Array.map(issue.path ?? [], (key) => {
        const text = globalThis.String(Predicate.isPropertyKey(key) ? key : key.key);
        return String.includes(".")(text) ? `[${text}]` : text;
      }),
      ".",
    ),
    message: issue.message,
  });
};

/** Decodes `input` with `schema`; a refusal is a `DecodeError` naming the file, line and field path. */
export const decodeFile =
  <A>(schema: Schema.Decoder<A>, source: DecodeSource) =>
  (input: unknown): Result.Result<A, DecodeError> =>
    Result.mapError(Schema.decodeUnknownResult(schema)(input), (error) =>
      decodeErrorOf(source, error),
    );
