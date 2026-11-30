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
import { DEFAULT_BASE } from "../commands/link.ts";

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
    /** The running viewer's URL, without waiting for a start or stop under way. */
    readonly url: Effect.Effect<Option.Option<string>>;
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
      // The state is cleared and the server's interruption started together, under the lock and
      // uninterruptibly, so a cancelled stop never leaves a viewer the state does not know. Only the
      // wait for the server to drain its open requests can be cancelled; the drain goes on in the
      // layer's scope, and the lock is free for the next start meanwhile.
      const stop = Effect.uninterruptibleMask((restore) =>
        SynchronizedRef.modifyEffect(running, (current) =>
          Option.match(current, {
            onNone: () => Effect.succeed([Option.none<Fiber.Fiber<void>>(), current] as const),
            onSome: ({ fiber }) =>
              Effect.map(
                Effect.forkIn(Fiber.interrupt(fiber), scope),
                (closing) => [Option.some(closing), Option.none<Running>()] as const,
              ),
          }),
        ).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeed({ stopped: false }),
              onSome: (closing) => restore(Fiber.await(closing)).pipe(Effect.as({ stopped: true })),
            }),
          ),
        ),
      );
      const url = Effect.map(
        SynchronizedRef.get(running),
        Option.map(({ url: at }) => at),
      );
      return LocalViewer.of({ start, stop, url });
    }),
  );
}
/**
 * The base of a link into the viewer: the viewer this process started, when one runs, so a link
 * opens where it is served; otherwise `prd serve`'s default.
 */
export const viewerBase = Effect.serviceOption(LocalViewer).pipe(
  Effect.flatMap(
    Option.match({ onNone: () => Effect.succeedNone, onSome: (viewer) => viewer.url }),
  ),
  Effect.map(Option.getOrElse(() => DEFAULT_BASE)),
);

export const serveStartOperation = Struct.assign(operations["serve-start"], {
  run: () => Effect.flatMap(LocalViewer, (viewer) => viewer.start),
});
export const serveStopOperation = Struct.assign(operations["serve-stop"], {
  run: () => Effect.flatMap(LocalViewer, (viewer) => viewer.stop),
});
