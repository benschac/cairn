import { OperationError } from "@prddd/contract";
import { Console, Effect, Runtime, Schema } from "effect";

/** The human-facing CLI renders the same failure code and recovery hint as the JSON adapter. */
class CliFailure extends Schema.TaggedError<CliFailure>()("CliFailure", OperationError.fields) {
  override readonly [Runtime.errorReported] = false;
}

export const withHint = (error: OperationError) =>
  `error ${error.code}: ${error.message}\n${error.hint}`;

/** Prints `render` of the failure on standard error and fails the command, so it exits 1. */
export const reportOperationErrorAs =
  (render: (error: OperationError) => string) =>
  <A, R>(result: Effect.Effect<A, OperationError, R>) =>
    result.pipe(
      Effect.mapError((error) => new CliFailure(error)),
      Effect.tapError((error) => Console.error(render(error))),
    );

export const reportOperationError = reportOperationErrorAs(withHint);
