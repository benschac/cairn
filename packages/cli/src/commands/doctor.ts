import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import { environmentLayer } from "../environment.ts";
import { doctor, exitCodeOf, formatChecks } from "../doctor.ts";

export const doctorCommand = Command.make(
  "doctor",
  {},
  Effect.fn(function* () {
    const results = yield* doctor().pipe(
      Effect.provide(environmentLayer),
      Effect.catch(() => doctor(".", true)),
    );
    yield* Console.log(formatChecks(results));
    process.exitCode = exitCodeOf(results);
  }),
).pipe(Command.withDescription("Check git, project configuration and planner availability"));
