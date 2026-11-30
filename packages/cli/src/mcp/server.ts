import { Array, Context, Effect, Layer, Ref, Schema, Scope, Semaphore } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { CLI_VERSION } from "../observability.ts";
import { tools } from "./tools.ts";

const registrations = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const writers = yield* Semaphore.make(1);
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
              );
              const invocation = Effect.scoped(operation).pipe(Effect.provideContext(services));
              return yield* Array.contains(effects, "local-write")
                ? writers.withPermit(invocation)
                : invocation;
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
  registrations,
});
