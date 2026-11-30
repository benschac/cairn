import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Clock, Duration, Effect, Ref } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";

import { isAbandoned } from "../src/operations/owner.ts";

/** A spawner that records the program of each command and answers every one with `birth` on stdout. */
const answering = (birth: string) =>
  Effect.gen(function* () {
    const real = yield* ChildProcessSpawner.ChildProcessSpawner;
    const asked = yield* Ref.make<ReadonlyArray<string>>([]);
    const spawner = ChildProcessSpawner.make((command) =>
      Ref.update(
        asked,
        Array.append(ChildProcess.isStandardCommand(command) ? command.command : ""),
      ).pipe(
        Effect.andThen(
          real.spawn(
            ChildProcess.make(process.execPath, [
              "-e",
              "process.stdout.write(process.argv[1])",
              birth,
            ]),
          ),
        ),
      ),
    );
    return { asked: Ref.get(asked), spawner };
  });

it.effect("a probe that cannot start leaves the owner's birth unknown and the owner alive", () =>
  Effect.gen(function* () {
    const spawner = ChildProcessSpawner.make(() => Effect.die("spawn EPERM"));
    const abandoned = yield* isAbandoned(process.pid, "Mon Nov 30 12:00:00 2026", null).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    expect(abandoned).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a live owner's start time is read through the ChildProcessSpawner service", () =>
  Effect.gen(function* () {
    const { asked, spawner } = yield* answering("Mon Nov 30 12:00:00 2026\n");
    const check = (birth: string) =>
      isAbandoned(process.pid, birth, null).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
    const same = yield* check("Mon Nov 30 12:00:00 2026");
    expect(same).toBe(false);
    const reused = yield* check("Sun Nov 29 08:00:00 2026");
    expect(reused).toBe(true);
    const commands = yield* asked;
    expect(commands).toEqual(
      Array.replicate(process.platform === "win32" ? "powershell.exe" : "/bin/ps", 2),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

/** No process here has this PID, as a host's PIDs look from inside a container. */
const unseen = 2147483647;

it.effect("an owner whose PID this process cannot see is alive until its lease lapses", () =>
  Effect.gen(function* () {
    const renewed = yield* Clock.currentTimeMillis;
    yield* TestClock.adjust(Duration.seconds(30));
    const fresh = yield* isAbandoned(unseen, null, null, renewed);
    expect(fresh).toBe(false);
    yield* TestClock.adjust(Duration.seconds(1));
    const lapsed = yield* isAbandoned(unseen, null, null, renewed);
    expect(lapsed).toBe(true);
    const neverRenewed = yield* isAbandoned(unseen, null, null, null);
    expect(neverRenewed).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a visible owner with another start time is alive while its lease is fresh", () =>
  Effect.gen(function* () {
    const { spawner } = yield* answering("Mon Nov 30 12:00:00 2026\n");
    const check = (birth: string, renewed: number | null) =>
      isAbandoned(process.pid, birth, null, renewed).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
    const renewed = yield* Clock.currentTimeMillis;
    yield* TestClock.adjust(Duration.seconds(30));
    // Another PID namespace's PID 12 is an unrelated process here, with another start time.
    const fresh = yield* check("Sun Nov 29 08:00:00 2026", renewed);
    expect(fresh).toBe(false);
    yield* TestClock.adjust(Duration.seconds(1));
    const lapsed = yield* check("Sun Nov 29 08:00:00 2026", renewed);
    expect(lapsed).toBe(true);
    const same = yield* check("Mon Nov 30 12:00:00 2026", null);
    expect(same).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("this process's own PID with another origin is alive while its lease is fresh", () =>
  Effect.gen(function* () {
    const renewed = yield* Clock.currentTimeMillis;
    yield* TestClock.adjust(Duration.seconds(30));
    const fresh = yield* isAbandoned(process.pid, null, "another runtime", renewed);
    expect(fresh).toBe(false);
    yield* TestClock.adjust(Duration.seconds(1));
    const lapsed = yield* isAbandoned(process.pid, null, "another runtime", renewed);
    expect(lapsed).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a renewal stamped more than the lapse window ahead of the clock counts as lapsed", () =>
  Effect.gen(function* () {
    yield* TestClock.adjust(Duration.hours(2));
    const renewed = yield* Clock.currentTimeMillis;
    // The clock is set back after the owner's last renewal, and then the owner dies.
    yield* TestClock.setTime(renewed - 30_000);
    const withinWindow = yield* isAbandoned(unseen, null, null, renewed);
    expect(withinWindow).toBe(false);
    yield* TestClock.setTime(renewed - Duration.toMillis(Duration.hours(1)));
    const anHourAhead = yield* isAbandoned(unseen, null, null, renewed);
    expect(anHourAhead).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);
