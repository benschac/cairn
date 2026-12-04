import { Array, Option, Result, Schema, String, Struct, pipe } from "effect";

import { PrdSectionId, SpecSectionId, TaskId } from "./ids.ts";

export const SessionId = Schema.String.check(Schema.isPattern(/^s_[a-z0-9]{6,}$/u)).pipe(
  Schema.brand("SessionId"),
);
export type SessionId = typeof SessionId.Type;

/** A full git commit sha: 40 lowercase hex characters. Short shas are not accepted. */
export const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)).pipe(
  Schema.brand("Sha"),
);
export type Sha = typeof Sha.Type;

export const Trailers = Schema.Struct({
  /** The sections or PRD items the commit builds. */
  sections: Schema.NonEmptyArray(Schema.Union([PrdSectionId, SpecSectionId])),
  /** The agent session that made the commit, when its trailer names one. */
  sessionId: Schema.optionalKey(SessionId),
  taskId: TaskId,
});
export type Trailers = typeof Trailers.Type;

export const TrailerFailure = Schema.Literals([
  "missing-task",
  "duplicate-task",
  "duplicate-session",
  "missing-section",
  "invalid",
]);
export type TrailerFailure = typeof TrailerFailure.Type;

/** Why a commit message's trailers were refused. */
export class TrailerError extends Schema.TaggedError<
  TrailerError,
  { readonly brand: unique symbol }
>()("TrailerError", {
  detail: Schema.String,
  reason: TrailerFailure,
}) {}

export const formatTrailers = (trailers: Trailers): string =>
  pipe(
    Array.map(trailers.sections, (section) => `Cairn-Section: ${section}`),
    Array.prepend(`Cairn-Task: ${trailers.taskId}`),
    Array.appendAll(
      Array.map(
        Option.toArray(Option.fromUndefinedOr(trailers.sessionId)),
        (id) => `Cairn-Session: ${id}`,
      ),
    ),
    Array.join("\n"),
  );

/**
 * The key, then the rest of the line as the value. `s` lets the value hold any character, so a stray
 * carriage return or Unicode line separator in it reaches validation instead of hiding the line.
 */
const TRAILER_LINE = /^Cairn-(Task|Section|Session):[ \t]*(.*?)[ \t]*$/su;

const TrailerKey = Schema.Literals(["Task", "Section", "Session"]);
type TrailerKey = typeof TrailerKey.Type;
const decodeTrailerKey = Schema.decodeUnknownOption(TrailerKey);

/** A `Cairn-<key>: <value>` line, or a failure for any other line. */
const readTrailer = (line: string): Result.Result<{ key: TrailerKey; value: string }, void> =>
  pipe(
    String.match(TRAILER_LINE)(line),
    Option.flatMap(([, key, value = ""]) =>
      Option.map(decodeTrailerKey(key), (decoded) => ({ key: decoded, value })),
    ),
    Result.fromOption(() => undefined),
  );

const refuse = (reason: TrailerFailure, detail: string) => new TrailerError({ detail, reason });

/** The value of a trailer that appears at most once: `None` when it is absent. */
const atMostOne = (
  values: ReadonlyArray<string>,
  key: TrailerKey,
  duplicate: TrailerFailure,
): Result.Result<Option.Option<string>, TrailerError> =>
  Array.match(values, {
    onEmpty: () => Result.succeed(Option.none()),
    onNonEmpty: ([value, ...rest]) =>
      Array.isReadonlyArrayNonEmpty(rest)
        ? Result.fail(refuse(duplicate, `more than one Cairn-${key} trailer`))
        : Result.succeed(Option.some(value)),
  });

/** The value of a trailer that has to appear exactly once. */
const single = (
  values: ReadonlyArray<string>,
  key: TrailerKey,
  missing: TrailerFailure,
  duplicate: TrailerFailure,
): Result.Result<string, TrailerError> =>
  Result.flatMap(atMostOne(values, key, duplicate), (value) =>
    Option.match(value, {
      onNone: () => Result.fail(refuse(missing, `no Cairn-${key} trailer`)),
      onSome: Result.succeed,
    }),
  );

const decodeTrailers = Schema.decodeUnknownResult(Trailers);

/** Reads the prddd trailers out of a commit message. Other lines are ignored. */
export const parseTrailers = (message: string): Result.Result<Trailers, TrailerError> =>
  Result.gen(function* () {
    const trailers = Array.filterMap(String.split(message, /\r?\n/u), readTrailer);
    const values = (key: TrailerKey) =>
      Array.map(
        Array.filter(trailers, (trailer) => trailer.key === key),
        ({ value }) => value,
      );
    const taskId = yield* single(values("Task"), "Task", "missing-task", "duplicate-task");
    const session = yield* atMostOne(values("Session"), "Session", "duplicate-session");
    const sections = values("Section");
    if (!Array.isReadonlyArrayNonEmpty(sections)) {
      return yield* Result.fail(refuse("missing-section", "no Cairn-Section trailer"));
    }
    const required = { sections, taskId };
    const input = Option.match(session, {
      onNone: () => required,
      onSome: (sessionId) => Struct.assign(required, { sessionId }),
    });
    return yield* Result.mapError(decodeTrailers(input), (error) =>
      refuse("invalid", error.message),
    );
  });
