import { operations } from "@prddd/contract";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Schema,
  Struct,
  SynchronizedRef,
} from "effect";
import { HttpServer } from "effect/http";
import { MainCheckout } from "../main-checkout.ts";
import { serverFor } from "../serve.ts";

class StartFailed extends Schema.TaggedError<StartFailed>()("ViewerStartFailed", {
  occupied: Schema.Boolean,
}) {
  override get message() {
    return this.occupied ? "The viewer port is already in use." : "The viewer could not start.";
  }
  operationError() {
    return {
      code: this.occupied ? "port-in-use" : "serve-failed",
      hint: this.occupied
        ? "Choose another CAIRN_PRESENCE_PORT or stop its current listener."
        : "Check the repository and viewer server configuration.",
      field: null,
    };
  }
}

interface Running {
  readonly url: string;
  readonly fiber: Fiber.Fiber<void>;
}

export class LocalViewer extends Context.Service<
  LocalViewer,
  {
    readonly start: Effect.Effect<{ url: string; alreadyRunning: boolean }, StartFailed>;
    readonly stop: Effect.Effect<{ stopped: boolean }>;
  }
>()("@prddd/cli/LocalViewer") {
  static readonly layer = Layer.effect(
    LocalViewer,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const root = yield* (yield* MainCheckout).root;
      const running = yield* SynchronizedRef.make(Option.none<Running>());
      const start = SynchronizedRef.modifyEffect(running, (current) =>
        Effect.gen(function* () {
          if (Option.isSome(current))
            return [{ url: current.value.url, alreadyRunning: true as boolean }, current] as const;
          const ready = yield* Deferred.make<string, StartFailed>();
          const serve = Layer.build(serverFor(root, true)).pipe(
            Effect.flatMap((context) =>
              Deferred.succeed(
                ready,
                HttpServer.formatAddress(Context.get(context, HttpServer.HttpServer).address),
              ),
            ),
            Effect.andThen(Effect.never),
            Effect.catchCause((cause) => {
              const error = Option.getOrUndefined(Cause.findErrorOption(cause));
              return Deferred.fail(
                ready,
                new StartFailed({
                  occupied:
                    Predicate.isTagged(error, "ServeError") &&
                    Predicate.hasProperty(error.cause, "code") &&
                    error.cause.code === "EADDRINUSE",
                }),
              ).pipe(Effect.asVoid);
            }),
            Effect.scoped,
          );
          const fiber = yield* Effect.forkIn(serve, scope);
          const url = yield* Deferred.await(ready).pipe(
            Effect.onExit((exit) => (Exit.isFailure(exit) ? Fiber.interrupt(fiber) : Effect.void)),
          );
          return [{ url, alreadyRunning: false as boolean }, Option.some({ url, fiber })] as const;
        }),
      );
      const stop = SynchronizedRef.modifyEffect(running, (current) =>
        Effect.gen(function* () {
          if (Option.isSome(current)) yield* Fiber.interrupt(current.value.fiber);
          return [{ stopped: Option.isSome(current) }, Option.none<Running>()] as const;
        }),
      ).pipe(Effect.uninterruptible);
      return LocalViewer.of({ start, stop });
    }),
  );
}
export const serveStartOperation = Struct.assign(operations["serve-start"], {
  run: () => Effect.flatMap(LocalViewer, (viewer) => viewer.start),
});
export const serveStopOperation = Struct.assign(operations["serve-stop"], {
  run: () => Effect.flatMap(LocalViewer, (viewer) => viewer.stop),
});
