# Layers that register

Credit: Harry Solovay, "Advanced Effect Design Patterns", Effect Miami 3, chapter XIV "Layers
that register", from [50:18](https://youtu.be/_tSGby_q890?t=3018). The PRD does not credit it yet.

> Let a layer register into an implicit, `Context.Reference`-backed registry, and look entries up
> when they're needed.

Providing such a layer adds no service. It adds an entry to a map the consumer already holds,
because a `Context.Reference` always has a value and `yield*` of it never fails. Plugging
something in becomes providing its layer, and the layers provided are the entries: there is no list
to keep in step with what is built.

The code below is the slide's, rewritten against the installed `effect@4.1.6` and this
repository's rules: `MutableHashMap` for `Map`, a tagged error for a missing entry, and the
captured context without its `Scope`. It was type-checked with `packages/cli`'s `tsconfig.json`
and its Effect diagnostics, and its tests ran under `@effect/vitest`. Read the declarations before
you copy a call: `Reference` and `omit` in `Context.d.ts`, `effectDiscard`, `sync` and
`succeed` in `Layer.d.ts`, `context` and `provideContext` in `Effect.d.ts`, through
`core-index.md`.

## The shape

```ts
import { Context, Effect, Layer, MutableHashMap, Option, Schema, Scope, String, flow } from "effect";

type Handler = (input: string) => Effect.Effect<string>;

// 1. The registry. A Reference always has a value, so `yield* HandlerRegistry` never fails.
export const HandlerRegistry = Context.Reference<MutableHashMap.MutableHashMap<string, Handler>>(
  "app/HandlerRegistry",
  { defaultValue: () => MutableHashMap.empty() },
);

// 2. A layer that provides nothing. Building it adds an entry; closing its scope removes it.
export const layerHandler = <R>(
  name: string,
  f: (input: string) => Effect.Effect<string, never, R>,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* HandlerRegistry;
      const captured = yield* Effect.context<R>();
      const context = Context.omit(Scope.Scope)(captured);
      MutableHashMap.set(registry, name, flow(f, Effect.scoped, Effect.provideContext(context)));
      yield* Effect.addFinalizer(() => Effect.sync(() => MutableHashMap.remove(registry, name)));
    }),
  );

// 3. Look the entry up when it is needed, not when the consumer is built.
export class NoHandler extends Schema.TaggedError<
  NoHandler,
  { readonly brand: unique symbol }
>()("NoHandler", { handler: Schema.String }) {}

export const dispatch = Effect.fn("dispatch")(function* (name: string, input: string) {
  const registry = yield* HandlerRegistry;
  return yield* Option.match(MutableHashMap.get(registry, name), {
    onNone: () => Effect.fail(new NoHandler({ handler: name })),
    onSome: (handler) => handler(input),
  });
});

// 4. Provide to register, with a registry of the program's own.
export const freshRegistry = Layer.sync(HandlerRegistry, () =>
  MutableHashMap.empty<string, Handler>(),
);

const upper = layerHandler("upper", (s) => Effect.succeed(String.toUpperCase(s)));
dispatch("upper", "hi").pipe(Effect.provide(upper.pipe(Layer.provideMerge(freshRegistry)))); // "HI"
```

Where it departs from the slide, and why:

- `Layer.effectDiscard` in place of `Effect.gen(... return Layer.empty).pipe(Layer.unwrap)`. It is
  the same layer, and its effect has the layer's `Scope` for the finalizer.
- The finalizer. The talk's takeaway says to "unregister on scope close if layers come and go".
  Without it an entry outlives the program that provided it.
- `Context.omit(Scope.Scope)`, and `Effect.scoped` before `Effect.provideContext`. The context
  captured while a layer is built holds that layer's `Scope`; each call runs in a scope of its own
  instead. This is the checklist's "Carrying context" row (`prd.refactors.carrying-context`).
- A missing entry fails with `NoHandler` rather than returning a message as the value.

## Traps

- **The default is one map for the whole process.** `Context.Reference` calls `defaultValue`
  once and caches the result on the key itself (`getDefaultValue` in
  `node_modules/effect/src/Context.ts`). Every program and every test in the process that does not
  provide the registry shares one map. Provide a fresh one per program and per test with
  `Layer.sync`. `Layer.succeed(HandlerRegistry, MutableHashMap.empty())` is not fresh: the map is
  made once, when the module loads, and every build of that layer hands out the same one.
- **Registrants and consumer must see the same registry.** Put the fresh registry under the
  registering layers with `Layer.provideMerge`, so they write into it and the consumer reads it:
  `Layer.mergeAll(upper, lower).pipe(Layer.provideMerge(freshRegistry))`. With `Layer.provide`
  the registrants get it, and the consumer reads the default.
- **Look up late.** Do not depend on the order in which layers merged side by side are built. A
  consumer that copies the registry while its own layer is built can miss an entry; one that looks
  up at each call cannot.
- **A second registration of a name replaces the first without a word.** Where that is a mistake,
  as two MCP tools with one name would be, check `MutableHashMap.has` and fail the layer.
- **The immutable form adds up only when chained.** Effect's `ErrorReporter.layer` registers into
  `CurrentErrorReporters`, a `Context.Reference<ReadonlySet<ErrorReporter>>`, by providing a new
  set instead of changing one, so nothing leaks between programs. With `mergeWithExisting: true`
  each layer adds to the set it finds where it is built. Two such layers in `Layer.mergeAll` each
  start from the default, and one replaces the other; chained with `Layer.provideMerge` they add up.

## When it fits

| The code needs | Use |
| --- | --- |
| Many entries, looked up by a name known only at run time (from a request, a log line, a trailer), that other modules add | Layers that register |
| One service that may or may not be there | `Effect.serviceOption` (`prd.refactors.optional-services`) |
| One implementation of a known service, chosen by the project | Provide its layer (`prd.refactors.layer-config`) |
| Entries known when the code is written, each of which must exist | A service per entry that the consumer requires, so a missing one is a type error: `HttpApiBuilder.group` (`effect/http-api`) and `RpcGroup.toLayer` (`effect/rpc`) work this way |
| A closed set the type checker should keep total, or one needed before anything runs | A list or `Record` in one module, with `Match.exhaustive` or `satisfies Record<Union, ...>` |

Effect builds some of its own registries this way. Use them before writing one:

- `HttpRouter.add` (`effect/http`) returns a layer that adds a route to the `HttpRouter`.
- `ErrorReporter.layer` is the immutable form above.
- `McpServer.toolkit`, `McpServer.resource` and `McpServer.prompt` (`effect/ai`,
  `node_modules/effect/dist/ai/McpServer.d.ts`) return layers that add tools, resources and
  prompts to the `McpServer`; `McpServer.registerToolkit` does the same as an effect.

## Where it applies

Checked against `main` at `6e338c58` on 2026-11-30.

### Written

| Where | What it does | How it stands |
| --- | --- | --- |
| `packages/cli/src/serve.ts` (`Routes`), `packages/cli/src/api.ts`, `packages/cli/src/presence.ts` | Each route is an `HttpRouter.add` layer. `Routes` merges them and `HttpRouter.serve` serves what they added. | Already the pattern, through Effect's router. A new route is one more layer in `Routes`. |
| `packages/cli/src/serve.ts` (`ReportedFailures`) | `ErrorReporter.layer([...])` registers the server's one reporter. | Already the immutable form. A second reporter chains with `Layer.provideMerge` and `mergeWithExisting: true`. |
| `packages/cli/src/run-log.ts` (`Attempt`), `packages/cli/src/cli-model.ts` (`Effort`), `packages/cli/src/commands/plan.ts` (`simulated`), `apps/viewer/src/subscription/page.ts` (`InPage`) | The repository's `Context.Reference`s: a number, an `Option` and two flags, each with a default. | Not registries. Their defaults are cached on the key the same way, which is harmless for an immutable value. |
| `packages/core/src/session.ts` (`sessionOf`), `packages/contract/src/session.ts` (`format: "claude-code" \| "unknown"`) | Reads Claude Code's log, the only format prddd reads. | One reader needs no registry. See session readers below for when the second arrives. |
| `packages/cli/src/models.ts` (`DEFAULT_KEY_VARIABLES`, the `Match` over `planner.source`) | Picks a provider from a string. | Does not fit: a closed set kept total by `Match.exhaustive` and `satisfies`. `.cairn/config.ts` (`prd.refactors.layer-config`) is the open way in. |

### In the PRD and spec, not built yet

| Section | What it asks | What the pattern gives it | Fit |
| --- | --- | --- | --- |
| `spec.cli.agent-access.mcp-server` (t179), `spec.cli.agent-access.more-tools` | "Tools come from a registry in `tools.ts`, a list of operations." "The registry stores each tool's handler when the server starts, and the transport calls it later", with the services captured at startup, `Scope` left out and each call scoped. "The registry holds only operations that exist" | `McpServer.toolkit` layers are that registry, built in. Each operation's toolkit layer registers its tool, so the layers provided are the tools advertised and an operation not built yet cannot be. The spec says to read `McpServer` in `effect/unstable/ai`; in `effect@4.1.6` it is `effect/ai`. Its declarations have `layerStdio`, `ProgressNotification` and `CancelledNotification`; check them against the spec's tests before choosing it over the SDK, as the spec asks. | Good |
| `prd.refactors.optional-services` ("A commit's session is read by the reader for the agent that wrote it, asked for by that agent's name ... no list of supported agents goes in `config.json`"), `prd.code-view` ("Other agents' logs come with their adapters"), `spec.sessions.reading` | Find a reader by an agent's name, read from data. | A session-reader registry keyed by agent name. Each adapter's layer registers its reader. The code view looks up the session's agent and gets `Option.none()` when no reader was provided, which is the PRD's "shows its diff alone and says why". `Effect.serviceOption` answers for one tag known in code; asked by a name from data, it needs a `Match` from name to tag, which is the list the PRD rules out. `sessionOf` is pure, so the registry holds functions and lives in `cli` or `adapters`, not `core`. | Good, once a second agent's log is read |
| `prd.outcomes.session-cost`, `spec.sessions.usage-records`, `prd.outcomes.attempts` (the harness: Claude Code, Codex, Pi) | Usage records in each harness's own format, Codex first. | The adapter's layer registers its usage reader beside its session reader, under the same name. | Good, with the row above |
| VISION.md's `adapters` package, `prd.orchestrator-contract`, `prd.contract-package` ("Adapters for Claude subagents, Pi, and plain shell scripts") | The package still to come. | Where those layers live: one layer per agent, registering what prddd reads from that agent. | Good |
| `prd.planning.comparing`, `prd.judging-the-plan.comparing` (t147) | The same requests to several planners or decision providers. | Not needed yet: [compare-models.md](../effect/compare-models.md) builds the contenders as a record from flags and config. A registry helps only if `config.ts` comes to export contenders by name. | Weak |

### Where it does not fit

Written here so it is not looked for again:

- The redactor's secret set (`spec.models`: "The Redactor adds both keys' values to its secret
  set"; `spec.sessions.redaction`). A registry filled by the layers a command built holds only the
  keys that process read, but a session log can hold a key the command never read. Redaction fails
  closed on everything config names, so it stays a function of config (`plannerKeyVariable`) and
  of the `.env*` names.
- CLI subcommands, and the docs reference that reads them
  (`spec.cli.documentation.reference-from-code`). `effect/cli` needs the whole set before it
  parses, and the docs read the same list.
- Lint rules, relation kinds, link steps and task categories: closed sets in `core` and
  `contract` kept total by the type checker, or a list in config.
- The viewer's command menu and the terminal view's keys (`prd.viewer.command-menu`,
  `prd.terminal.keys`). Effect UI's `update` is pure and a command is a Message; a registry
  would hold state outside the Model. A list in the module, filtered by what is in view, does it.
- The `Planner` and the `Judge`: one slot each. Provide the layer, and ask with
  `Effect.serviceOption` where the code can do without it.

## Tests

- Provide a fresh registry with `Layer.sync` in each `it.effect`. Never rely on the default.
- Test that a provided entry is found, that a missing one fails with `NoHandler`, that a handler
  runs with the services it was registered with although the caller lacks them, and that closing
  the layer's scope removes the entry. Removing the finalizer makes the last test fail.
