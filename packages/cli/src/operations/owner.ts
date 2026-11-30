import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect, Option, Predicate, String } from "effect";

const execute = promisify(execFile);

// Every Node worker in this process shares this high-resolution origin, even when its PID is reused.
export const runtimeOrigin = performance.timeOrigin.toString();

const birthOf = (pid: number) =>
  Effect.tryPromise(() =>
    process.platform === "win32"
      ? execute(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().Ticks`,
          ],
          { timeout: 3000 },
        )
      : execute("/bin/ps", ["-o", "lstart=", "-p", pid.toString()], {
          env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
          timeout: 3000,
        }),
  ).pipe(
    Effect.map(({ stdout }) => String.trim(stdout)),
    Effect.map(Option.liftPredicate(String.isNonEmpty)),
    Effect.catch(() => Effect.succeedNone),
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
