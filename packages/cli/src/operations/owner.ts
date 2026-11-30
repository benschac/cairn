import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node";
import { Cause, Clock, Duration, Effect, Layer, Option, Predicate, String } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// Every Node worker in this process shares this high-resolution origin, even when its PID is reused.
export const runtimeOrigin = performance.timeOrigin.toString();

const nodeSpawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
);
/** The caller's spawner, so a test can substitute one, or Node's when the caller provides none. */
const spawnerInUse = Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner).pipe(
  Effect.flatMap(
    Option.match({
      onSome: Effect.succeed,
      onNone: () =>
        Effect.service(ChildProcessSpawner.ChildProcessSpawner).pipe(Effect.provide(nodeSpawner)),
    }),
  ),
);

const birthOf = (pid: number) =>
  Effect.flatMap(spawnerInUse, (spawner) =>
    spawner.string(
      process.platform === "win32"
        ? ChildProcess.make(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().Ticks`,
            ],
            { stdin: "ignore", forceKillAfter: "250 millis" },
          )
        : ChildProcess.make("/bin/ps", ["-o", "lstart=", "-p", pid.toString()], {
            env: { LC_ALL: "C", TZ: "UTC" },
            extendEnv: true,
            stdin: "ignore",
            forceKillAfter: "250 millis",
          }),
    ),
  ).pipe(
    Effect.timeout("3 seconds"),
    Effect.map(String.trim),
    Effect.map(Option.liftPredicate(String.isNonEmpty)),
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      () => Effect.succeedNone,
    ),
  );

const ownBirth = Effect.runSync(Effect.cached(birthOf(process.pid)));
export const ownerBirth = Effect.map(ownBirth, Option.getOrNull);

/** How often an operation's owner renews its lease while the operation runs. */
export const leaseRenewal = Duration.seconds(10);
/** How long a lease outlives its last renewal. An owner whose lease is fresh is alive, whatever its PID says. */
export const leaseLapse = Duration.seconds(30);

/**
 * Whether a lease last renewed at `renewed` has lapsed at `now`, both in epoch milliseconds. A lease
 * is fresh only while its renewal is at most `leaseLapse` old and at most `leaseLapse` ahead of
 * `now`: a renewal further ahead was stamped before the clock was set back, and counting it fresh
 * would keep a dead owner's operation until the clock caught up. One never renewed has lapsed.
 */
const lapsed = (renewed: number | null, now: number) =>
  Option.match(Option.fromNullOr(renewed), {
    onNone: () => true,
    onSome: (at) => Duration.isGreaterThan(Duration.millis(Math.abs(now - at)), leaseLapse),
  });

/**
 * Whether the owner of an operation is gone. An owner whose lease, last renewed at `renewed`, is
 * fresh at `at` (the current time when none is given) is alive: PIDs collide across PID namespaces,
 * such as a container and its host sharing the checkout, so no PID, start time or origin overrules
 * the lease. Once the lease has lapsed, or for a row that has none, the owner is gone when it has
 * this process's PID and another runtime origin, when its PID is not visible, or when its PID is
 * visible with another start time.
 */
export const isAbandoned = Effect.fnUntraced(function* (
  pid: number,
  birth: string | null,
  origin: string | null,
  renewed: number | null = null,
  at: Option.Option<number> = Option.none(),
) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const now = yield* Option.match(at, {
    onNone: () => Clock.currentTimeMillis,
    onSome: Effect.succeed,
  });
  if (!lapsed(renewed, now)) return false;
  if (pid === process.pid && origin !== null) return origin !== runtimeOrigin;
  const missing = yield* Effect.try({
    try: () => process.kill(pid, 0),
    catch: (error) => Predicate.hasProperty(error, "code") && error.code === "ESRCH",
  }).pipe(Effect.match({ onSuccess: () => false, onFailure: (gone) => gone }));
  if (missing || birth === null) return missing;
  const current = yield* birthOf(pid);
  return Option.exists(current, (value) => value !== birth);
});
