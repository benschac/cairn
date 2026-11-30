import { Array, Option, Order, Result, Schema, SchemaIssue, String, pipe } from "effect";

import type { Trace, TraceStatement, TraceTask } from "./trace.ts";
import { Config } from "./config.ts";
import { Event, EventJson } from "./events.ts";
import { Manifest } from "./manifest.ts";
import { type Trailers, formatTrailers } from "./trailers.ts";

export { formatTrailers };

/** Thrown by the functions of `@prddd/contract/js`: `path` is the field that was refused, empty for the whole input. */
export class CairnContractError extends Schema.TaggedError<
  CairnContractError,
  { readonly brand: unique symbol }
>()("CairnContractError", {
  message: Schema.String,
  path: Schema.String,
}) {}

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

const fail = (error: Schema.SchemaError): never => {
  const issue = pipe(
    Array.head(formatIssue(error.issue).issues),
    Option.getOrElse(() => ({ message: error.message, path: [] as ReadonlyArray<unknown> })),
  );
  throw new CairnContractError({
    message: issue.message,
    path: Array.join(Array.map(issue.path ?? [], globalThis.String), "."),
  });
};

const parser =
  <A>(schema: Schema.Decoder<A>) =>
  (input: unknown): A =>
    Result.match(Schema.decodeUnknownResult(schema)(input), {
      onFailure: fail,
      onSuccess: (value) => value,
    });

/** The decoded manifest, or a thrown `CairnContractError`. */
export const parseManifest: (input: unknown) => Manifest = parser(Manifest);

/** One line of `events.jsonl` as an event, or a thrown `CairnContractError`. */
export const parseEvent: (line: string) => typeof EventJson.Type = parser(EventJson);

/** The decoded configuration, defaults filled, or a thrown `CairnContractError`. */
export const parseConfig: (input: unknown) => Config = parser(Config);

const decodeEvent: (input: unknown) => Event = parser(Event);
const encodeEvent = Schema.encodeSync(EventJson);

export const encodeEventLine = (input: unknown): string => encodeEvent(decodeEvent(input));

/** The trailer block as `--trailer` arguments for `git commit`, one pair per trailer line. */
export const trailerArgs = (trailers: Trailers): ReadonlyArray<string> =>
  Array.flatMap(String.split(formatTrailers(trailers), "\n"), (line) => ["--trailer", line]);

const VersionOnly = Schema.Struct({ version: Schema.Literal(1) });
const checkVersion = parser(VersionOnly);

/** Version 1 is the only version, so this checks it and returns the input. */
export const migrateManifest = (input: unknown): unknown => {
  checkVersion(input);
  return input;
};

/** Render a task's acceptance criteria from the PRD in its trace. */
export const formatStatements = (
  task: Pick<TraceTask, "statements">,
  trace: Pick<Trace, "prd">,
  { order }: { readonly order: "document" | "review" },
): string => {
  const statements = Array.filter(trace.prd.statements, (statement) =>
    Array.contains(task.statements, statement.id),
  );
  const ordered =
    order === "review"
      ? Array.sort(
          statements,
          Order.mapInput(Order.Boolean, (statement: TraceStatement) => !statement.human),
        )
      : statements;
  if (Array.isReadonlyArrayEmpty(ordered)) return "";
  return Array.join(
    Array.prepend(
      Array.map(ordered, (statement) => {
        const draft = statement.draft ? "DRAFT, nobody has agreed to this: " : "";
        const humanLabel = statement.human ? "A person judges this: " : "";
        const proof = Array.isReadonlyArrayEmpty(statement.provedBy)
          ? ""
          : ` (proved by ${Array.join(statement.provedBy, ", ")})`;
        return `- ${order === "review" ? "[ ] " : ""}${draft}${humanLabel}${statement.text}${proof}`;
      }),
      "Done when:",
    ),
    "\n",
  );
};
