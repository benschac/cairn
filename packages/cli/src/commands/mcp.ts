import { Effect, Layer, MutableRef, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { MainCheckout } from "../main-checkout.ts";
import { layer as gitLayer } from "../git-live.ts";
import { reportOperationError } from "../operations/cli.ts";
import { errorOf } from "../operations/run.ts";

// The command can be selected after global flags. Record an actual server interruption
// so the process teardown can distinguish it from an interrupted terminal command.
export const mcpInterrupted = MutableRef.make(false);

// Effect logs already use stderr. Other libraries can call the global console directly.
const protocolConsole = Effect.acquireRelease(
  Effect.sync(() => {
    const original = { log: console.log, info: console.info, debug: console.debug };
    console.log = console.info = console.debug = console.error.bind(console);
    return original;
  }),
  (original) =>
    Effect.sync(() => {
      console.log = original.log;
      console.info = original.info;
      console.debug = original.debug;
    }),
);

const closed = Effect.callback<void>((resume) => {
  const done = () => resume(Effect.void);
  if (process.stdin.readableEnded || process.stdin.destroyed) return done();
  process.stdin.once("end", done);
  process.stdin.once("close", done);
  process.once("SIGTERM", done);
  process.once("SIGINT", done);
  return Effect.sync(() => {
    process.stdin.off("end", done);
    process.stdin.off("close", done);
    process.off("SIGTERM", done);
    process.off("SIGINT", done);
  });
});

export const mcpCommand = Command.make(
  "mcp",
  {
    repo: Flag.String("repo").pipe(
      Flag.withDescription("Bind the MCP server to this repository"),
      Flag.optional,
    ),
  },
  ({ repo }) =>
    Effect.gen(function* () {
      yield* protocolConsole;
      const checkout = yield* MainCheckout;
      const root = yield* checkout.root.pipe(
        Effect.mapError((error) => errorOf(error, [])),
        reportOperationError,
      );
      const { stdioServer } = yield* Effect.promise(() => import("../mcp/server.ts"));
      yield* closed.pipe(
        Effect.provide(
          stdioServer.pipe(Layer.provide(Layer.merge(MainCheckout.fixed(root), gitLayer(root)))),
        ),
      );
    }).pipe(
      Effect.onInterrupt(() => Effect.sync(() => MutableRef.set(mcpInterrupted, true))),
      Effect.scoped,
      Effect.provide(MainCheckout.layer(Option.getOrElse(repo, () => "."))),
    ),
).pipe(Command.withDescription("Serve repository operations to an MCP client over stdio"));
