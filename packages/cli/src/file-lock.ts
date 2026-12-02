import { randomUUID } from "node:crypto";
import { Effect, FileSystem, Predicate, Schedule, Schema } from "effect";
import { createFile } from "./atomic-write.ts";
import { isAbandoned, ownerBirth, runtimeOrigin } from "./operations/owner.ts";

/** Who holds a lock file: the process, as the operation journal records an owner, and this hold. */
const LockOwner = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Int,
    birth: Schema.NullOr(Schema.String),
    origin: Schema.NullOr(Schema.String),
    token: Schema.String,
  }),
);

/**
 * Holds `lock` for the rest of the scope, created only if absent so two processes cannot both hold
 * it. While another process holds it, this waits `spacing` and tries again up to `times` times,
 * failing with `FileAlreadyExists` after that. A lock whose owner process is gone is taken over,
 * and only if it still holds what was judged. The release removes the lock only while it is still
 * this hold's own.
 */
export const holdLock = Effect.fn("holdLock")(function* (
  lock: string,
  options: { readonly times: number; readonly spacing: Schedule.Schedule<unknown> } = {
    times: 50,
    spacing: Schedule.spaced("100 millis"),
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const birth = yield* ownerBirth;
  const mine = yield* Schema.encodeEffect(LockOwner)({
    pid: process.pid,
    birth,
    origin: runtimeOrigin,
    token: randomUUID(),
  });
  const reclaim = Effect.gen(function* () {
    // Only a lock file is read: a pipe or a device could block the read for good.
    const info = yield* fs.lstat(lock);
    if (info.type !== "File") return;
    const held = yield* fs.readFileString(lock);
    const owner = yield* Schema.decodeEffect(LockOwner)(held);
    const abandoned = yield* isAbandoned(owner.pid, owner.birth, owner.origin);
    const still = yield* fs.readFileString(lock);
    if (abandoned && still === held) yield* fs.remove(lock);
  }).pipe(Effect.ignore);
  const release = Effect.gen(function* () {
    const held = yield* fs.readFileString(lock);
    if (held === mine) yield* fs.remove(lock);
  }).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => Effect.void),
    Effect.orDie,
  );
  // Each attempt is one create, so only it runs uninterrupted; the waits between attempts can be
  // interrupted.
  const attempt = Effect.acquireRelease(createFile(lock, mine), () => release);
  yield* attempt.pipe(
    Effect.tapError((e) => (Predicate.isTagged(e, "FileAlreadyExists") ? reclaim : Effect.void)),
    Effect.retry({
      while: (e) => Predicate.isTagged(e, "FileAlreadyExists"),
      times: options.times,
      schedule: options.spacing,
    }),
  );
});
