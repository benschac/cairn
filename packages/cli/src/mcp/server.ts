import { Array, Context, Effect, Fiber, Layer, Ref, Schema, Scope, Semaphore } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { LocalViewer } from "../operations/serve.ts";
import { CLI_VERSION } from "../observability.ts";
import { tools } from "./tools.ts";

const registrations = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const writers = yield* Semaphore.make(1);
    // A status read may overlap a live plan. Once cancellation starts it must see the journal
    // after the writer has closed its child processes and recorded any published files.
    const closingWriter = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    type Services = Effect.Services<ReturnType<(typeof tools)[number]["call"]>>;
    const startup = yield* Effect.context<Exclude<Services, Scope.Scope>>();
    const services = Context.omit(Scope.Scope)(startup);
    yield* Effect.forEach(
      tools,
      ({ descriptor, effects, call }) =>
        server.addTool({
          tool: descriptor,
          annotations: Context.empty(),
          handle: (payload: unknown) =>
            Effect.gen(function* () {
              const request = yield* McpSchema.McpRequestContext;
              const token = request.requestMetadata?.["progressToken"];
              const count = yield* Ref.make(0);
              const progress = (message: string, done?: number, total?: number) =>
                Effect.gen(function* () {
                  if (!Schema.is(McpSchema.ProgressToken)(token)) return;
                  const completed = done ?? (yield* Ref.updateAndGet(count, (n) => n + 1));
                  yield* server.notifications["notifications/progress"]({
                    progressToken: token,
                    progress: completed,
                    total,
                    message,
                  }).pipe(Effect.orDie);
                });
              const operation: Effect.Effect<McpSchema.CallToolResult, never, Services> = call(
                payload,
                progress,
                request.protocolVersion === "2025-03-26",
              );
              const invocation = Effect.scoped(operation).pipe(Effect.provideContext(services));
              if (Array.contains(effects, "local-write")) {
                return yield* writers.withPermit(
                  Effect.scoped(
                    Effect.gen(function* () {
                      const worker = yield* Effect.forkScoped(invocation);
                      return yield* Fiber.join(worker).pipe(
                        Effect.onInterrupt(() =>
                          Ref.set(closingWriter, Fiber.await(worker).pipe(Effect.asVoid)).pipe(
                            Effect.andThen(Fiber.interrupt(worker)),
                            Effect.ensuring(Ref.set(closingWriter, Effect.void)),
                          ),
                        ),
                      );
                    }),
                  ),
                );
              }
              if (descriptor.name === "status") yield* Effect.flatten(Ref.get(closingWriter));
              return yield* invocation;
            }),
        }),
      { discard: true },
    );
  }),
);

export const stdioServer = McpServer.layerStdio({
  name: "prd",
  version: CLI_VERSION,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  registrations: registrations.pipe(Layer.provide(LocalViewer.layer)),
});
