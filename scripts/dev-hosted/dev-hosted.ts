// Starts the hosted stack on this machine and prints where to open it:
//
//   pnpm dev:hosted            the Worker through `alchemy dev`, the viewer through Vite
//   pnpm dev:hosted --reset    the same, from an empty data directory
//
// Ctrl-C, SIGTERM and a failure each stop both. See spec.hosted-launch.local-development.pnpm-dev-hosted.

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer, Path, Runtime, Schema, String } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { portIsFree, startedStack } from "./harness.ts";
import { localPlanOf } from "./plan.ts";

class NotInCheckout extends Schema.TaggedError<NotInCheckout, { readonly brand: unique symbol }>()(
  "NotInCheckout",
  { cwd: Schema.String },
) {
  // The command prints this message itself, so the runtime does not print it again.
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `${this.cwd} is not inside a git checkout`;
  }
}

/**
 * The root of the checkout this command runs in: a worktree's own root, not the main checkout's.
 * `git` prints nothing and fails outside a checkout, and the spawner does not look at its exit
 * status, so an empty or relative answer is the failure.
 */
const rootOfCheckout = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const printed = yield* spawner
    .string(ChildProcess.make("git", ["rev-parse", "--show-toplevel"]))
    .pipe(
      Effect.map(String.trim),
      Effect.orElseSucceed(() => ""),
    );
  return path.isAbsolute(printed) ? printed : yield* new NotInCheckout({ cwd: process.cwd() });
});

const command = Command.make(
  "dev-hosted",
  {
    reset: Flag.Boolean("reset").pipe(
      Flag.withDescription("Start from an empty data directory"),
      Flag.withDefault(false),
    ),
  },
  ({ reset }) =>
    Effect.gen(function* () {
      const root = yield* rootOfCheckout;
      const { dataDir, ports } = yield* localPlanOf(root, portIsFree);
      const stack = yield* startedStack({ dataDir, ports, reset, onLine: Console.log });
      // Everything runs until a signal interrupts this fiber, or a child stops.
      return yield* stack.exited;
    }).pipe(
      Effect.scoped,
      Effect.tapErrorTag(["AlreadyRunning", "ChildExited", "NotReady", "NotInCheckout"], (error) =>
        Console.error(error.message),
      ),
    ),
).pipe(Command.withDescription("Start the hosted Worker and the viewer on this machine"));

Command.run(command, { version: "0.0.0" }).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  NodeRuntime.runMain,
);
