import type { Trace } from "@prddd/contract";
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
import { buildTrace } from "./api.ts";
import { readableNotes } from "./load-trace.ts";
import { gitCommonDir, MainCheckout } from "./main-checkout.ts";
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
      // The notes come from a private copy of cairn.db, so the live database gets no sidecar files.
      const build = buildTrace(readableNotes(notes)).pipe(Effect.provide(MainCheckout.fixed(root)));
      const refresh = Effect.gen(function* () {
        const built = yield* build;
        const hash = yield* built.hash;
        const previous = yield* Ref.get(last);
        if (Option.contains(previous, hash)) return [];
        const trace = built.trace();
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
      // Refs live in git's common directory, which `.git` need not be. Without one, or when git
      // does not answer in time, the poll still sees what git changes. The lookup starts with the
      // `.cairn` watcher, once the first trace has been emitted, so a stalled lookup delays neither.
      const refs = Stream.unwrap(
        gitCommonDir(root).pipe(
          Effect.timeout("2 seconds"),
          Effect.map((common) =>
            Stream.mergeAll(
              Array.map(["refs", "HEAD", "packed-refs"], (name) => watch(path.join(common, name))),
              { concurrency: "unbounded" },
            ),
          ),
          Effect.orElseSucceed(() => Stream.empty),
        ),
      );
      const triggers = Stream.merge(watch(path.join(root, ".cairn")), refs).pipe(
        Stream.debounce("100 millis"),
        // The first tick comes at once; the first build has already run, so the poll starts at two seconds.
        Stream.merge(Stream.drop(Stream.tick("2 seconds"), 1)),
      );
      return Stream.concat(Stream.make(undefined), triggers).pipe(
        Stream.mapEffect(() => refresh),
        Stream.flatMap((results: ReadonlyArray<Result.Result<Trace, TraceLoadError>>) =>
          Stream.fromIterable(results),
        ),
      );
    }),
  );
