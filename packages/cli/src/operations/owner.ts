import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node";
import { Cause, Effect, Layer, Option, Predicate, String } from "effect";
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

export const isAbandoned = Effect.fnUntraced(function* (
  pid: number,
  birth: string | null,
  origin: string | null,
) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (pid === process.pid && origin !== null) return origin !== runtimeOrigin;
  const missing = yield* Effect.try({
    try: () => process.kill(pid, 0),
    catch: (error) => Predicate.hasProperty(error, "code") && error.code === "ESRCH",
  }).pipe(Effect.match({ onSuccess: () => false, onFailure: (gone) => gone }));
  if (missing || birth === null) return missing;
  const current = yield* birthOf(pid);
  return Option.exists(current, (value) => value !== birth);
});
