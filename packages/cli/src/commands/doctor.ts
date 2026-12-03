import { Console, Effect, Runtime, Schema } from "effect";
import { Command } from "effect/cli";
import { environmentLayer } from "../environment.ts";
import { doctor, exitCodeOf, formatChecks } from "../doctor.ts";

/** A check failed. The lines already say what to fix, so the runtime only exits with status 1. */
export class DoctorFailed extends Schema.TaggedError<
  DoctorFailed,
  { readonly brand: unique symbol }
>()("DoctorFailed", {}) {
  override readonly [Runtime.errorReported] = false;
}

export const doctorCommand = Command.make(
  "doctor",
  {},
  Effect.fn(function* () {
    const results = yield* doctor().pipe(
      Effect.provide(environmentLayer),
      Effect.catch(() => doctor(".", true)),
    );
    yield* Console.log(formatChecks(results));
    return yield* exitCodeOf(results) === 0 ? Effect.void : Effect.fail(new DoctorFailed());
  }),
).pipe(
  Command.withDescription("Check git, project configuration, planner availability and agent files"),
);
