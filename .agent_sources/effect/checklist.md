# Effect checklist

Run this list while you write code in this repository and again over your diff before you commit. Every package, app and script that imports `effect` is Effect code. Use the core modules there instead of native JavaScript.

Each row gives the smell, the Effect API that replaces it, and where to read that API. The APIs were checked against the installed `effect@4.1.5`. Read the declaration before you call an export, because argument order and data-first or data-last forms differ between modules:

```sh
rg -n '^\| Array \| (dedupeWith|cartesian) \|' .agent_sources/effect/core-index.md   # gives Start and End
sed -n '<Start>,<End>p' node_modules/effect/dist/Array.d.ts
```

The **Check** column names what enforces a row: a `core/*` rule from `lint/effect-core-plugin.mjs` or an `@effect/tsgo` diagnostic set in `tsconfig.base.json`. A row with no check is a review item, and you are the check. When a review gives the same correction twice, add it here as a row, so the next diff is checked against it: see [traits.md](../patterns/traits.md). [native-to-effect.md](native-to-effect.md) has the one-line replacement for each native call.

## Scan your diff

Run these over the lines you added. Every hit is either a row below or a case you can justify.

```sh
# lines you added since the branch below yours (main for a single branch), committed or not
base=main
added() { git diff "$base" -U0 -- packages apps scripts | rg '^\+[^+]'; }
added | rg 'new (Map|Set)\b|Map\.groupBy|Object\.(keys|values|entries|fromEntries|hasOwn|assign|groupBy)'  # collections
added | rg '\[\.\.\.|Array\.(from|of)\('                                    # spreads and native builders
added | rg '\b(for|while)\s*\(|\bdo\s*\{'                                      # loops
added | rg '\?\?|\?\.|[!=]== (null|undefined)'                                 # absence handled by hand
added | rg '\.length\b|\[0\]|\[\w+ - 1\]|\.at\('                              # emptiness and indexing
added | rg 'switch \(|typeof |instanceof |else if'                           # branching
added | rg '\{ ?\.\.\.\w+|Object\.assign'                                     # object spread updates
added | rg 'JSON\.|Date\.|Math\.(random|max|min)|console\.|process\.(env|exit|argv)|setTimeout|setInterval|new Promise|async |await |fetch\('
added | rg 'class \w+ extends Error|throw |try \{|catch \('                    # errors
added | rg 'Schema\.(decode|encode)\w*Sync|as unknown as|as any|: any\b'       # boundaries and casts
added | rg 'Effect\.context\b|run(Fork|Promise|Sync|Callback)With|provideContext'  # stored effects: what context they carry
added | rg 'status: [1-5][0-9]{2}'                                              # a status outside an error's Respondable method: let the error render it
added | rg 'writeFile(String)?\(|fs\.exists\('                                # writes a reader can see half done
added | rg 'mapFields|Struct\.(pick|omit)\(\[|type \w+ = (Omit|Pick)<'          # a second shape of a schema: declare the fields once
```

The checks that `pnpm check` runs catch most of the first five lines. The rest are review items.

## Data and collections

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| `xs.map`, `.filter`, `.flatMap`, `.some`, `.every`, `.join`, `.forEach`, `.findIndex`, `.includes` on an array | `Array.map(xs, f)`, `Array.filter`, `Array.flatMap`, `Array.some`, `Array.every`, `Array.join(xs, sep)`, `Array.forEach`, `Array.findFirstIndex` (`Option`), `Array.contains`. All are dual: `Array.map(xs, f)` or `pipe(xs, Array.map(f))`. Callbacks get `(a, i)` only | `preferEffectArray` | `core-index.md` rows `Array` |
| `for`, `for-of`, `for-in`, `while`, `do-while` | Pure: `Array.map`, `Array.filterMap`, `Array.reduce(xs, init, f)`, `Array.mapAccum` (state and output), `Array.scan`, `Array.forEach` for an assertion or a side effect. Effects: `Effect.forEach`, `Effect.reduce`. Sequences: `Array.makeBy(n, f)`, `Array.range(a, b)`, `Array.unfold(seed, f)`. Nested loops over pairs: `Array.cartesian(a, b)`. A loop that must stop early, poll or walk by index stays, with `// loop: <reason>` on the line above | `core/no-native-loop`, `core/no-yield-in-loop` | `packages/core/test/task-machine.test.ts` (`Array.cartesian`), `apps/viewer/test/demo.test.ts` (`Array.mapAccum`) |
| `[...a, ...b]`, `[...xs, x]`, `[x, ...xs]`, `[...iterable]`, `Array.from(it)`, `Array.of` | `Array.appendAll(a, b)`, `Array.append(xs, x)`, `Array.prepend(xs, x)`, `Array.flatten([a, b, c])`, `Array.fromIterable(it)`, `Array.copy(xs)`, `Array.make(a, b)`; an optional element, `Option.toArray(o)` | `core/no-array-spread` | `packages/contract/src/trailers.ts` |
| `new Map`, `new Set`, `Map.groupBy`, `Object.groupBy` | String keys: `Record.fromIterableWith(xs, (x) => [k, v])`, `Record.fromIterableBy(xs, key)`, read with `Record.get` (`Option`). Grouping: `Array.groupBy(xs, key)` (a `Record` of non-empty arrays). Unique: `Array.dedupe`, `Array.dedupeWith(xs, eq)`. Membership or non-string keys: `HashSet.fromIterable`, `HashSet.has`, `HashMap.fromIterable`, `HashMap.get` (immutable, `Equal`-based). Mutable local state only: `MutableHashMap`, `MutableHashSet` | `core/no-native-collection`, `core/no-set-dedupe` | `apps/viewer/src/trace.ts` (`HashSet`), `packages/core/src/section-ids.ts` |
| `xs.length === 0`, `xs.length > 0`, `!xs.length`, `if (xs.length)` | `Array.isReadonlyArrayNonEmpty(xs)` narrows to `NonEmptyReadonlyArray`, after which `Array.headNonEmpty`, `Array.lastNonEmpty`, `Array.max` need no `Option`; `Array.isReadonlyArrayEmpty`; both branches, `Array.match(xs, { onEmpty, onNonEmpty })`. Strings: `String.isEmpty`, `String.isNonEmpty` | `core/no-length-check`, `strictBooleanExpressions` | `Array` rows `isReadonlyArrayNonEmpty`, `match` |
| `xs[0]`, `xs[xs.length - 1]`, `xs[i] ?? d`, `xs.at(-1)` | `Array.head`, `Array.last`, `Array.get(xs, i)` (all `Option`); non-empty, `Array.headNonEmpty`, `Array.lastNonEmpty` | `noUncheckedIndexedAccess` makes the native form `T \| undefined` | `Array` rows `head`, `get` |
| A `Map` keyed by id just to drop duplicates | `Array.dedupeWith(xs, (a, b) => a.id === b.id)` | | `Array` row `dedupeWith` |
| Hand-written zip, chunk, window, prefix split | `Array.zip`, `Array.zipWith`, `Array.chunksOf`, `Array.window`, `Array.span`, `Array.takeWhile`, `Array.dropWhile`, `Array.splitWhere`, `Array.partition` | | `Array` rows |
| `Math.max(...xs)`, a `let` total | `Array.max(xs, Order.Number)` (non-empty only), `Number.sumAll(xs)` | | [native-to-effect.md](native-to-effect.md) |
| `.sort(...)`, `.toSorted(...)` | `Array.sort(xs, Order.Number)`, `Array.sortWith(xs, key, order)`, `Array.sortBy(...orders)` | `core/no-native-sort` | `Order` rows |
| `s.trim()`, `.split`, `.slice`, `.startsWith`, `.replace`, `.toLowerCase` | `String.trim(s)`, `String.split(s, sep)` (dual, returns a `NonEmptyArray`), `String.slice(start, end)(s)`, `String.startsWith(prefix)(s)`, `String.replace(pattern, with)(s)`: most `String` functions are data-last only, so call them curried or in a `pipe` | `preferEffectString` | `String` rows |

## Option and absence

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| `x ?? fallback`, `x?.y ?? d` on a value that may be missing | `Option.fromNullishOr(x)`, then `Option.map`, `Option.flatMap`, `Option.getOrElse(o, () => d)`; `Option.fromNullOr`, `Option.fromUndefinedOr` for one kind of absence | | `Option` rows |
| A function that returns `T \| undefined` or `T \| null` | Return `Option<T>`; wrap a nullable function with `Option.liftNullishOr(f)`; a predicate, `Option.liftPredicate` | | `Option` rows |
| `if (o._tag === "Some")`, `Option.isSome` then `.value` | `Option.match(o, { onNone, onSome })`, `Option.map`, `Option.getOrElse` | | `apps/viewer/src/trace.ts`, `apps/viewer/src/markdown.ts` |
| Several optionals combined by hand | `Option.all([a, b])` or `Option.all({ a, b })`, `Option.zipWith`, `Option.firstSomeOf`, `Option.orElse` | | `apps/viewer/src/markdown.ts` (`Option.all`) |
| `.map(f).filter((x) => x != null)` | `Array.flatMapNullishOr(xs, f)`; `Option` results, `Array.getSomes(Array.map(xs, f))` | | [native-to-effect.md](native-to-effect.md) |
| `x === null`, `x !== undefined` checks in a condition | `Predicate.isNotNull`, `Predicate.isNotUndefined`, `Predicate.isNotNullish`; better, decode to `Option` at the boundary (`Schema.OptionFromNullOr`, `Schema.OptionFromNullishOr`) | `strictBooleanExpressions` for truthiness | `Predicate` rows |

## Branching

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| `switch` | `Match.value(x).pipe(Match.when(...), Match.exhaustive)`; a `_tag` union, `Match.valueTags(x, { A: ..., B: ... })` or `Match.tag`; a reusable matcher, `Match.type<T>()`; a Schema union, `Schema.toTaggedUnion("kind")` and its `.match` | `core/no-switch` | `apps/viewer/src/markdown.ts` (`Match.type`), `apps/viewer/src/trace.ts` (`Node.match`) |
| `if`/`else if` chains or nested ternaries over a literal union or a `kind` field | `Match` as above, ending in `Match.exhaustive` so a new case fails to compile; `Match.orElse` only for an open set | | `Match` rows `when`, `tag`, `exhaustive` |
| `typeof x === "string"`, a hand-written `isRecord` | `Predicate.isString`, `isNumber`, `isBoolean`, `isFunction`, `isObject`, `isReadonlyObject`, `isUndefined`, `hasProperty`, `isTagged`; compose with `Predicate.and`, `Predicate.or`, `Predicate.not`; a value with a schema, `Schema.is(schema)` | `core/no-typeof-check` | `node_modules/effect/ai-docs/src/10_predicate/` |
| Non-boolean conditions: `if (s)`, `if (xs.length)`, `cond ? a : b` on a number | An explicit boolean: `String.isNonEmpty(s)`, `Array.isReadonlyArrayNonEmpty(xs)`, `Predicate.isNotUndefined(x)` | `strictBooleanExpressions` | |
| `x instanceof SchemaClass` | `Schema.is(SchemaClass)(x)` | `instanceOfSchema` | |

## Records and structs

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| `Object.keys`, `Object.values`, `Object.entries`, `Object.fromEntries` | `Record.keys`, `Record.values`, `Record.toEntries`, `Record.fromEntries`, `Record.map`, `Record.filter`, `Record.filterMap`, `Record.reduce`, `Record.collect` | `preferEffectRecord` | `Record` rows |
| `obj[key]`, `key in obj`, `Object.hasOwn(obj, key)` on a dynamic key | `Record.get(r, key)` (`Option`), `Record.has(r, key)` | `preferEffectRecord` for `Object.*` | `apps/viewer/src/trace.ts` (`Record.get`) |
| `{ ...r, [k]: v }`, `delete r[k]` | `Record.set(r, k, v)`, `Record.remove(r, k)`, `Record.modify(r, k, f)`, `Record.union` | | `Record` rows |
| `{ ...s, x: f(s.x) }` updating fields of a struct | `Struct.evolve(s, { x: f })`; pick and omit, `Struct.pick(s, ["a"])`, `Struct.omit(s, ["a"])`; rename, `Struct.renameKeys` | | `packages/core/src/room-machine.ts` (`Struct.evolve`), `packages/cli/test/presence.test.ts` (`Struct.omit`) |

## Equality and ordering

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| A comparator `(a, b) => a.x - b.x` | `Order.mapInput(Order.Number, (a) => a.x)`, `Order.Struct({ ... })`, `Order.combine`, `Order.flip`; `Order.max`, `Order.min`, `Order.clamp` | `core/no-native-sort` | `Order` rows |
| Deep equality by hand, `JSON.stringify(a) === JSON.stringify(b)` | `Equal.equals(a, b)` on Effect data (`Data`, Schema classes, `HashSet`, `HashMap`, `Option`); `Equivalence.mapInput`, `Equivalence.Struct`, `Struct.makeEquivalence` for plain shapes | `globalJson` | `Equal`, `Equivalence` rows |
| Value objects compared by reference | `Data.Class`, `Data.TaggedClass`, `Data.taggedEnum`, or a Schema class: they implement `Equal` | | `Data` rows |

## Schema

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| A `type` or `interface` for data that crosses a boundary (file, socket, URL, CLI, Model) | A schema in `packages/contract`, with `typeof X.Type`. Do not redeclare a contract type | | `packages/contract/src/` |
| A discriminated union written by hand | `Schema.Union([...]).pipe(Schema.toTaggedUnion("kind"))`, then `.match`, `.guards`; `Schema.TaggedStruct` for a `_tag` member | `schemaStructWithTag` (advisory) | `packages/contract/src/judgments.ts`, `apps/viewer/src/trace.ts` |
| An id that is just `string` | `Schema.String.pipe(Schema.check(Schema.isPattern(...)), Schema.brand("TaskId"))` | | `packages/contract/src/ids.ts` |
| Validation with `if` and `throw` | `Schema.check(Schema.isMinLength(1), ...)`, `Schema.isGreaterThanOrEqualTo`, `Schema.isPattern`, `Schema.NonEmptyString`, `Schema.Finite`, `Schema.Int`; a custom rule, `Schema.makeFilter` | | `Schema` rows `check`, `is*` |
| `JSON.parse`, `as Foo` on unknown input | `Schema.decodeUnknownEffect(Schema.fromJsonString(Foo))`; `Schema.decodeUnknownSync` only at module load for a bundled asset or in a test | `globalJson`, `globalJsonInEffect`, `schemaSync` (advisory) | `packages/contract/src/index.ts` (`PresenceJson`), `packages/cli/src/presence.ts` |
| A class with a constructor that checks fields | `Schema.Class<X>("X")({ ... })`, `Schema.TaggedClass`; build with `X.make(...)` | `newSchemaClass` (advisory) | `node_modules/effect/ai-docs/src/01_effect/02_schema/` |
| A model's reply checked by a `Schema.makeFilter` against a runtime list (categories, IDs, targets) while its field is a free string, or a prompt that lists the allowed values | Hydrate the list into the schema the model is given: `Schema.Literals(list)` after `Array.isReadonlyArrayNonEmpty`, or a `Schema.Struct` keyed by the targets with `Record.fromEntries`; keep the filter only for what JSON Schema cannot say | | [schemas-from-the-model.md](schemas-from-the-model.md); `packages/core/src/judging/questions.ts` (`taskQuestions`); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=2459), Effect Miami 3, "Schemas from the model" |
| Hand-written test fixtures | `it.prop` with the contract schemas, or `Arbitrary.schema(S)` | | `apps/viewer/test/trace.test.ts`, `apps/viewer/test/demo.test.ts` |
| A second schema for the same record at another boundary: `X.mapFields(Struct.pick([...]))` or `Struct.omit`, an `Omit<X, ...>` type beside a schema, an `as const` list of field names that must match a schema, two structs sharing most of their fields | Declare the fields once and extract each variant: `const V = VariantSchema.make({ variants, defaultVariant })`, each field `V.FieldOnly([...])(schema)` or `V.Field({ a: S1, b: S2 })`, then `V.extract(fields, "a")`; read field names with `Struct.keys(Variant.fields)`. For a table, `Model.Class` or `Model.Struct` with `GeneratedByDb`, `Sensitive`, `JsonFromString`. Not for a function narrowing its input, nor a shape that only adds fields (`Schema.fieldsAssign`) | | [variant-schemas.md](variant-schemas.md); `packages/contract/src/spec-index.ts` (`IndexedSection`, `DerivedSection`, `IndexProse`), `packages/contract/src/manifest.ts` (`ManifestTask`, `TaskDraft`), `packages/cli/src/trace-store.ts` (`Sessions`, a `Model.Struct`); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=1561), Effect Miami 3, "Variant schemas", from 26:01 |

### Variant schemas

A record that goes to several places, each seeing part of it, is declared once with each field saying
which variants have it. [variant-schemas.md](variant-schemas.md) says when that fits and when a `pick` or
`fieldsAssign` is the right tool, lists `Model`'s fields for a table, and gives the traps.

## Effects and errors

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| A function that returns `Effect.gen(...)` | `Effect.fn("name")(function* (...) {...}, ...combinators)`, or `Effect.fnUntraced` | `effectFnOpportunity` (advisory) | `packages/cli/src/presence.ts` (`Room.join`), `node_modules/effect/AGENTS.md` |
| An inner Effect success callback reads a result bound by an outer success callback | Bind both results with `yield*` in one generator | `core/no-nested-effect-callbacks` | [Simplifying Excessive Nesting](https://effect.website/docs/v4/code-style/do), `apps/viewer/src/load.ts` (`fetchTrace`) |
| `class X extends Error`, `throw`, `try`/`catch` | `class X extends Schema.TaggedError<X>()("X", { ... }) {}`; `return yield* new X(...)`; `Effect.try({ try, catch })`, `Effect.tryPromise` | `extendsNativeError`, `tryCatchInEffectGen` | `packages/contract/src/trailers.ts`, `scripts/land/land.ts` |
| A route that catches its errors to build a response with a status: `catchTag` or `matchEffect` into `HttpServerResponse.text(..., { status })`, a catch-all into a `500` | The error renders itself: `implements HttpServerRespondable.Respondable` with `[HttpServerRespondable.symbol]()`, and `override readonly [ErrorReporter.ignore] = true` on a failure the route owes. The handler only fails. Decode parameters into an ignored error of your own: the built-in `400` for a `SchemaError` is still reported. Provide an `ErrorReporter.layer` at the server's root. With `HttpApi`, annotate the error's schema with `HttpApiSchema.status` or `asProblem` | | [errors-that-render-themselves.md](errors-that-render-themselves.md); `packages/cli/src/api.ts` (`MalformedParams`, `RevisionUnknown`, `GitFailed`), `packages/cli/src/serve.ts` (`ReportedFailures`); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=1208), Effect Miami 3, "Errors that render themselves", from 20:08 |
| `Effect.catch` with an `if` on `_tag` | `Effect.catchTag("X", f)`, `Effect.catchTag(["X", "Y"], f)`, `Effect.catchTags({ X: f, Y: g })`; `Effect.mapError`, `Effect.tapError`, `Effect.orElseSucceed`, `Effect.ignore` | `catchIfTagToCatchTag` and other `catch*` style diagnostics (advisory) | `scripts/land/land.ts` (`catchTags`), `node_modules/effect/ai-docs/src/01_effect/04_errors/` |
| `Promise`, `async`, `await`, `new Promise` | `Effect.gen`, `Effect.tryPromise`, `Effect.callback` | `newPromise`, `asyncFunction` (advisory) | `ai-docs/src/01_effect/01_basics/10_creating-effects.ts` |
| `Effect.runPromise` inside an effect | `yield*` it; a program entry, `NodeRuntime.runMain` | `runEffectInsideEffect` | `scripts/land/land.ts` |

## Services and layers

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| A module-level singleton, a function that takes its dependencies as arguments | `class X extends Context.Service<X, {...}>()("cairn/...") { static readonly layer = Layer.effect(X, ...) }`; build with `X.of({...})` | | `packages/cli/src/presence.ts` (`Room`), `ai-docs/src/01_effect/03_services/` |
| `Effect.provide` scattered through a program | Compose with `Layer.provide`, `Layer.provideMerge`, `Layer.mergeAll`; provide once at the entry | `strictEffectProvide` (advisory), `multipleEffectProvide` | `packages/cli/src/serve.ts` |
| A long-running server started by hand | `Layer.launch`, `NodeHttpServer.layerConfig` | | `packages/cli/src/serve.ts` |
| A family of services declared alike, each its own `Context.Service` and `Layer` that differ only in an item type and an id | A curried factory that wraps `Context.Service` and attaches what every member shares as statics, so each member is one line: `class Wire extends Recorder<Wire, Request>()("cairn/...") {}`, then `Wire.layer`. Annotate the factory with an interface that extends `Context.ServiceClass<Self, Id, Shape>` and adds the statics: `<Self, A>() => <const Id extends string>(id: Id): Recorder<Self, Id, A> => ...`. Inside, take `const Key = Context.Service<Self, Shape>()(id)`, declare `class Tag extends Key { static readonly layer = Layer.effect(Tag, ...) }` and return `Tag`, rather than `Object.assign` on the key | `classSelfMismatch` (it flags `class Tag extends Context.Service<Self, ...>()` written inline; extending the precomputed `Key` passes) | `packages/cli/test/fixtures/recorder.ts` (`Recorder`), `packages/cli/test/fixtures/recording-client.ts` (`Wire`); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=7), Effect Miami 3, "Service factories", from 0:07 |
| A string in config that picks one of several implementations: a `Match` or `Record` from a provider name to a constructor, with fields for each one's key and URL | Take the implementation as a layer. The user's config file is ordinary TypeScript that default-exports the layer, built with the provider package's own `layer` and its key read with `Config.Redacted`: `{ planner: AnthropicLanguageModel.model(name).pipe(Layer.provide(AnthropicClient.layerConfig({ apiKey: Config.Redacted("ANTHROPIC_API_KEY") }))) }`. The library imports it, decodes the export with `Schema.declare((u): u is Layer.Layer<LanguageModel.LanguageModel, unknown, HttpClient.HttpClient> => Layer.isLayer(u))`, returns the decoded layer from an `Effect` piped through `Layer.unwrap`, and provides it once at the entry, so library code only sees the service | | `packages/cli/src/models.ts` (`apiModel`, the match `prd.refactors.layer-config` replaces); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=236), Effect Miami 3, from 3:56 |
| A flag that says whether a service is there, or a stand-in whose every call fails, provided when the real one cannot be built | Provide the layer only when it can be built, choosing `X.live` or `Layer.empty` at the entry, and ask for it with `Effect.serviceOption(X)`, which returns an `Option` and adds nothing to the requirements. Keep `yield* X` for a service the code cannot do without | | `packages/cli/src/judge.ts` (`Judge.whenConfigured`), `packages/cli/src/commands/plan.ts` (`judging`); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=498), Effect Miami 3, "Capabilities and metadata", from 8:18 (`serviceOption` at [10:22](https://youtu.be/_tSGby_q890?t=622)) |
| A `Match` or `Record` from a name known only at run time (from a request, a log line, a trailer) to a handler, which each module that adds a handler has to edit: an MCP tool, an agent's session reader | A layer per handler that provides no service and adds the handler to a `Context.Reference`-backed registry, with a finalizer that removes it; look the name up when it is needed and get an `Option`. Use Effect's own registry where there is one: `HttpRouter.add`, `ErrorReporter.layer`, `McpServer.toolkit`. Give each program and test a fresh registry with `Layer.sync`, because the Reference's default is one map for the whole process. A closed set the type checker should keep total stays a `Match` | | `packages/cli/src/serve.ts` (`Routes`, `ReportedFailures`), [layers-that-register.md](../patterns/layers-that-register.md); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=3018), Effect Miami 3, "Layers that register" |
| Several effects, often concurrent, sharing one stateful service whose state lives in a `Ref` (a `Chat`, an in-memory store), so each sees the others' changes; or a prompt rebuilt by hand to carry an earlier prompt and the reply to it | Give each effect its own copy, taken from the shared one, with `Effect.provideServiceEffect`: `const branch = Effect.provideServiceEffect(Chat.Chat, Effect.gen(function* () { const chat = yield* Chat.Chat; return yield* Chat.fromPrompt(yield* Ref.get(chat.history)) }))`, then `Effect.forEach(items, (item) => branch(ask(item)), { concurrency })` with the shared opening provided once. Each branch sees the opening and only its own turns, and the shared one keeps just the opening. Continue a conversation by adding a turn to its `Chat` (a retry sends only the error). Do not branch state that must stay shared, such as a running total or a budget: that stays one `Ref` | | `packages/cli/src/chat.ts` (`branch`), `packages/cli/src/planner.ts` (`withRetry`, `splitTrunk`), `packages/cli/src/refine.ts` (`draftRounds`); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=703), Effect Miami 3, "Branching conversations", from 11:43 |

## Resources and scopes

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| Open and close by hand, `finally`, a forgotten `removeEventListener` | `Effect.acquireRelease(acquire, release)`, `Effect.addFinalizer`, `Effect.scoped`; `Stream.fromEventListener` removes its listener | | `apps/viewer/src/presence.ts`, `packages/cli/src/presence.ts` |
| A fiber started and never stopped | `Effect.forkScoped` ties it to the scope | | `packages/cli/src/presence.ts` |
| An effect stored at one point and run at another, by code with a different context: a map of handlers, a callback a library or a runtime calls (an MCP tool, a Durable Object's `webSocketMessage` or `alarm`, a keypress or signal listener, a subscription's `attach`, a test's `sut`), run with the context captured whole by `Effect.context()` | Capture where it is stored, typed by what it needs: `Effect.context<Database>()`. At runtime that holds the whole context, the `Scope` of the layer or test that captured it included, so choose what goes along: `Context.pick(Database)` keeps one service, `Context.omit(Scope.Scope)` drops the scope. Where it runs, `flow(f, Effect.scoped, Effect.provideContext(context))`, or `Effect.runForkWith(context)` / `Effect.runPromiseWith(context)` outside a fiber. `provideContext` merges and the captured services win, so with `Effect.scoped` outside it the captured `Scope` shadows the fresh one and whatever a run acquires stays open until the app shuts down; `Effect.scoped` goes first, closest to the effect, so each run releases what it acquired. A handler that needs a scope per call can instead keep `Scope.Scope` in its `R` and let the caller provide one | | `packages/cli/test/git.test.ts` (`GitWrites`, `Context.pick`), `packages/core/test/derive.model.test.ts` (`callerContext`, `Context.omit`), `packages/cli/test/fixtures/scripted-terminal.ts` (scoped first), `packages/cli/src/presence.ts` (`Room.join` keeps `Scope` in its `R`; `createEffectActor` captures the context and swaps in a scope of the actor's own); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=949), Effect Miami 3, "Carrying context", from 15:49 |

## Concurrency

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| Independent effects run one after another | `Effect.forEach(xs, f, { concurrency: n \| "unbounded" })`, `Effect.all(..., { concurrency })`; `{ discard: true }` when the results are unused | `missingConcurrencyOption` (advisory) | `scripts/land/land.ts` |
| A `let` shared between fibers | `Ref.make`, `Ref.update`, `Ref.updateAndGet`, `Ref.modify`; state others watch, `SubscriptionRef.make` and `SubscriptionRef.changes` | | `packages/cli/src/presence.ts` (`Ref.updateAndGet`) |
| A hand-rolled buffer or event bus | `Queue.bounded`, `Queue.unbounded`, `Queue.offer`, `Queue.take`; fan-out, `PubSub` | | `ai-docs/src/01_effect/07_pubsub/` |
| Waiting on another fiber's result | `Deferred.make`, `Deferred.succeed`, `Deferred.await`; `Fiber.join`, `Fiber.interrupt` | | `Deferred`, `Fiber` rows |

## Stream

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| Event listeners, callbacks, sockets or polling that push values | `Stream.fromEventListener`, `Stream.callback`, `Stream.fromQueue`, `Stream.fromPubSub`, `Stream.fromEffectSchedule`; transform with `Stream.map`, `Stream.filterMap`, `Stream.mapEffect`, `Stream.merge`, `Stream.debounce`, `Stream.throttle`; run with `Stream.runForEach`, `Stream.runCollect`, `Stream.runDrain` | | `apps/viewer/src/presence.ts`, `ai-docs/src/03_stream/` |

## Time, schedules and config

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| `Date.now()`, `new Date()` | `Clock.currentTimeMillis`, `DateTime.now`, `DateTime.formatIso`; a schema field, `Schema.DateTimeUtcFromString` | `globalDate`, `globalDateInEffect` | `packages/contract/src/events.ts`, `ai-docs/src/07_datetime/` |
| A number of milliseconds | `Duration.seconds(30)`, `Duration.millis`, `Duration.minutes` | | `scripts/agent-sources/refresh-pattern-sources.ts` |
| `setTimeout`, `setInterval`, a retry loop | `Effect.sleep`, `Effect.timeout`, `Effect.repeat({ schedule, until })`, `Effect.retry` with `Schedule.spaced`, `Schedule.exponential`, `Schedule.recurs`, `Schedule.during`, `Schedule.jittered` | `globalTimers`, `globalTimersInEffect` | `scripts/land/land.ts` (`Schedule.during`), `ai-docs/src/06_schedule/` |
| `process.env.X` | `Config.String("X")`, `Config.Port`, `Config.Int`, `Config.Boolean`, `Config.Redacted`, `Config.withDefault`, `Config.option`, `Config.schema` | `processEnv`, `processEnvInEffect` | `packages/cli/src/serve.ts` |
| An entrypoint reading variables in several places, or a deploy and a Worker listing secrets separately | One env `Context.Service` per entrypoint: `Config.all` over a shared base, extended with `Struct.assign`, provided with `Layer.succeed` | | `.agent_sources/patterns/shared-config.md` |

## Logging and output

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| `console.log` for diagnostics | `Effect.log`, `Effect.logInfo`, `Effect.logDebug`, `Effect.logWarning`, `Effect.annotateLogs`; a logfmt logger on stderr, `Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)])` | `globalConsole`, `globalConsoleInEffect` | `scripts/agent-sources/index-xstate-docs.ts`, `ai-docs/src/08_observability/` |
| Printing a program's result | `Console.log` | | `scripts/land/land.ts` |

## Platform

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| `node:fs`, `node:path`, `fileURLToPath` | `FileSystem.FileSystem` (`readFileString`, `writeFileString`, `readDirectory`, `exists`), `Path.Path` (`join`, `resolve`, `fromFileUrl`), provided by `NodeServices.layer` | `nodeBuiltinImport` (advisory) | `scripts/agent-sources/index-xstate-docs.ts` |
| `child_process` | `ChildProcess.make(cmd, args, { cwd })` from `effect/process` through `ChildProcessSpawner` | | `scripts/land/land.ts`, `ai-docs/src/60_child-process/` |
| `fetch` | `HttpClient.HttpClient`, `HttpClient.filterStatusOk`, `FetchHttpClient.layer` from `effect/http` | `globalFetch`, `globalFetchInEffect` | `scripts/agent-sources/refresh-pattern-sources.ts`, `ai-docs/src/50_http-client/` |
| `fs.writeFileString(target, ...)` on a file something else reads (`.cairn/*`, a record in git's common directory, a generated index), or `fs.exists(target)` and then a write | Stage, then publish: `replaceFile(target, contents)` to replace, `createFile(target, contents)` to create only if absent (`FileAlreadyExists`). Underneath, `fs.makeTempDirectoryScoped({ directory: path.dirname(target), prefix: ".write-" })` in `Effect.scoped`, a write there, then `fs.rename` or `fs.link` with `Effect.catchReason("PlatformError", "AlreadyExists", ...)`. Not for an append-only log | | [atomic-writes.md](atomic-writes.md); `packages/cli/src/atomic-write.ts`, `scripts/gate/lock.ts` (`tryTake`); Harry Solovay, [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=1366), Effect Miami 3, "Atomic writes", from 22:46 |
| `process.argv`, top-level `await`, `process.exit` | `Command.make` with `Flag` and `Argument` from `effect/cli`, `Command.run`, `NodeRuntime.runMain` | | `scripts/agent-sources/index-xstate-docs.ts` |

Each unstable module you import must be listed in `allowedUnstableApis` in that project's `tsconfig.json`.

### Atomic writes

A file something else reads is written whole or not at all: `replaceFile` or `createFile` from
`packages/cli/src/atomic-write.ts`. [atomic-writes.md](atomic-writes.md) says which to use, what it does not
cover (an append-only log, several files together, a power cut) and how to test it.

## Effect UI viewer

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| Model fields typed by hand | A Schema-defined `Model`; Messages as fact-named schemas (`ReceivedPresence`, not `SetPresence`) | | `apps/viewer/src/model.ts` |
| Side effects in `update` | Return a Command (`Command.make(name, { args }, body)` from `@effect/ui`): an Effect that yields a Message | | `apps/viewer/EFFECT-UI.md`, `.agent_sources/effect-ui/index.md` |
| `addEventListener` or a socket in a view | A subscription: `Subscription.make(name, deps, build)` with its stream from `Stream.fromEventListener` and `Effect.acquireRelease` | | `apps/viewer/src/presence.ts` |
| A view that takes the data before `h`, or writes a return type | `fooView(h, data)` returns the builder with no return type, so `memoView` and `h.lazy` can call `fn(h, ...args)` | | `apps/viewer/src/view/linkNoticeView.ts` |
| An empty array as a child, or a conditional child written as `[]` | A hole: `false`, `null` or `undefined`; `Array.match` with `onEmpty: () => null`; `Option.getOrUndefined` for an optional child | | `apps/viewer/EFFECT-UI.md` "Keys, empty children and lists" |
| Child arrays built with spreads | `Array.map` into `.children(...)` (an array is flattened), `Array.flatten` for a list of lists, `Array.getSomes` for optional children | `core/no-array-spread` | `apps/viewer/src/view/searchView.ts` |
| A conditional attribute written with a spread or a ternary builder | `.attr(name, undefined)` leaves the attribute off; an attribute bundle is a function from the builder to the builder | | `apps/viewer/EFFECT-UI.md` "A view function" |
| A colour, a size or a timing written in a view | The names of `spec.viewer.design-system`: a class, or `.attr("style", styleText({ ... }))` from `effect-ui/attributes.ts` | | `apps/viewer/src/effect-ui/attributes.ts` |
| Reading a DOM event in a handler | The payload (`({ value }) => Message...`, `({ key }) => ...`); return `undefined` to ignore the event; a gesture that needs more is a mount on the element | | `apps/viewer/EFFECT-UI.md` "Event data" |
| A view test that calls `update` or inspects internals | `HtmlScene` from `@effect/ui/html/testing`: click what a person clicks, assert on what the view shows; `Story` for the Messages and Commands an update produces | | `apps/viewer/test/` |

## XState machines

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| A lifecycle tracked with flags | A machine built with `setupEffect` from `@xstate/effect`, context and events from the contract schemas | | `packages/core/src/task-machine.ts`, `.agent_sources/xstate-effect/index.md` |
| An Effect written inline in the machine config | Declare it in `setupEffect`'s implementations and refer to it by name | `xstate-effect/no-inline-effect` | `packages/core/node_modules/@xstate/effect/README.md` |
| Context updated with object spreads | `Struct.evolve`, `Array.filter`, `Array.map` in `assign` | | `packages/core/src/room-machine.ts` |

## Tests

| Smell | Effect API | Check | Read |
| --- | --- | --- | --- |
| A handful of example inputs | `it.prop(name, [Schema, ...], ([a]) => ...)` from `@effect/vitest`, generated from the contract schemas; `it.effect.prop` for an effectful property | | `apps/viewer/test/trace.test.ts`, `apps/viewer/test/demo.test.ts` |
| `Effect.runPromise` in a test | `it.effect(name, () => Effect.gen(...))`; shared services, `layer(X.layer)("name", (it) => ...)` | `floatingEffectInVitest` | `packages/core/test/task-machine.test.ts`, `ai-docs/src/09_testing/` |
| Real sleeps or timeouts in a test | `TestClock.adjust(Duration.seconds(n))`, `TestClock.setTime` from `effect/testing/TestClock`; `it.effect` provides the test clock, `it.live` the real one | | `node_modules/effect/dist/testing/TestClock.d.ts` |
| A loop of `expect` calls | One `expect(Array.map(cases, f)).toEqual(...)`, `Array.forEach`, or `it.prop` | `core/no-native-loop` | `packages/core/test/task-machine.test.ts` |
| A machine tested by poking its state | Send events, assert on the status it reports, include the events it must ignore | | `packages/core/test/task-machine.test.ts` |
| A test double rebuilt in each test file: a scripted `Terminal`, a hand-written stub of a service, an `HttpClient` that records requests | One fixture in `packages/cli/test/fixtures/` that takes only what differs between tests and names its return type: `scriptedTerminal(answers, display): Layer.Layer<Terminal.Terminal, never, R>`, `stubPlanner(calls): Calls`, the whole `Planner` shape, with every unscripted call dying by name, `Wire.client(answer)` | | `packages/cli/test/fixtures/scripted-terminal.ts`, `packages/cli/test/fixtures/stub-planner.ts`, `packages/cli/test/fixtures/recording-client.ts` |

Break the behaviour and watch each new test fail before you commit.

## Escape hatches

Use one only when the Effect form is worse, and say why on the same line.

- A loop that must stop early, poll or walk by index: `// loop: <reason>` on the line above it.
- An `@effect/tsgo` diagnostic at a real boundary: `// @effect-diagnostics-next-line <rule>:off -- <reason>`. A whole file only when it is not Effect code, as `scripts/guard/policy.ts` is.
- Never weaken a rule in `oxlint.config.ts`, `tsconfig.base.json` or `lint/` to land a change; ask the owner.
