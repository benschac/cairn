import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Ref } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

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
