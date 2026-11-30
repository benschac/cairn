import type { Trace } from "@prddd/contract";
import { traceOf } from "@prddd/core/trace";
import {
  Array,
  Effect,
  FileSystem,
  Option,
  Path,
  Ref,
  Result,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { inputsHashOf, loadInputWithNotes } from "./load-trace.ts";
import { MainCheckout } from "./main-checkout.ts";
import { watchNotes } from "./notes-snapshot.ts";

export class TraceLoadError extends Schema.TaggedError<
  TraceLoadError,
  { readonly brand: unique symbol }
>()("TraceLoadError", {
  message: Schema.String,
}) {}

export const traceStream = (root: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const last = yield* Ref.make(Option.none<string>());
      const database = path.join(root, ".cairn", "cairn.db");
      const notes = yield* watchNotes(database);
      const load = loadInputWithNotes(notes).pipe(Effect.provide(MainCheckout.fixed(root)));
      const refresh = Effect.gen(function* () {
        const input = yield* load;
        const hash = inputsHashOf(input);
        const previous = yield* Ref.get(last);
        if (Option.contains(previous, hash)) return [];
        const trace = traceOf(input);
        yield* Ref.set(last, Option.some(hash));
        return [Result.succeed(trace)];
      }).pipe(
        Effect.catch((error) =>
          Effect.as(Ref.set(last, Option.none()), [
            Result.fail(new TraceLoadError({ message: error.message })),
          ]),
        ),
      );
      const watch = (file: string) =>
        fs.watch(file).pipe(
          Stream.retry(Schedule.spaced("1 second")),
          Stream.repeat(Schedule.spaced("1 second")),
          Stream.map(() => undefined),
        );
      const triggers = Stream.mergeAll(
        Array.map([".cairn", ".git/refs", ".git/HEAD", ".git/packed-refs"], (file) =>
          watch(path.join(root, file)),
        ),
        { concurrency: "unbounded" },
      ).pipe(Stream.debounce("100 millis"), Stream.merge(Stream.tick("2 seconds")));
      return Stream.concat(Stream.make(undefined), triggers).pipe(
        Stream.mapEffect(() => refresh),
        Stream.flatMap((results: ReadonlyArray<Result.Result<Trace, TraceLoadError>>) =>
          Stream.fromIterable(results),
        ),
      );
    }),
  );
