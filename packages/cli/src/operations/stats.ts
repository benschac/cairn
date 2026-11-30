import { operations } from "@prddd/contract";
import { Effect, Schema, Struct } from "effect";
import { statsReport } from "../commands/stats.ts";
import { toolFailure } from "./tool-error.ts";

export const statsOperation = Struct.assign(operations.stats, {
  run: Effect.fn("stats.operation")(
    function* (input: typeof operations.stats.input.Type) {
      const since =
        input.since === null
          ? {}
          : {
              since: yield* Schema.decodeEffect(Schema.DateTimeUtcFromString)(input.since).pipe(
                Effect.mapError(toolFailure("invalid-input", "Use an ISO date for since.")),
              ),
            };
      return yield* statsReport({
        ...since,
        ...(input.category === null ? {} : { category: input.category }),
      });
    },
    Effect.mapError(toolFailure("stats-failed", "Check the manifest and event history.")),
  ),
});
