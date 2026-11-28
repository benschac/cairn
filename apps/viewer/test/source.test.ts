import { expect as assert, it } from "@effect/vitest";
import type { Trace } from "@cairn/contract";
import { Array, Effect, Option, Result, Schema, Stream } from "effect";
import { vi } from "vitest";

import { demoTrace } from "../src/demo.ts";
import {
  currentSource,
  isDemoBuild,
  loadTraceOnce,
  pollTrace,
  TRACE_POLL_INTERVAL,
} from "../src/load.ts";
import { Source, loadsOnce, sourceOfMode } from "../src/source.ts";
import { traceMessages } from "../src/subscription/trace.ts";
import { FetchHttpClient } from "effect/http";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const featureOf = (result: Result.Result<Trace, string>) =>
  Result.isSuccess(result) ? result.success.feature : result.failure;

const NAMED_MODES = ["demo", "local", "hosted", "serve"];

const kinds = Schema.Literals(["demo", "local", "hosted"]);

it.effect.prop(
  "a mode names the source of its own name, and no other mode names one",
  [kinds, Schema.String],
  ([kind, mode]) =>
    Effect.sync(() => {
      assert(sourceOfMode(kind)).toEqual(Option.some({ kind }));
      assert(Option.isSome(sourceOfMode(mode))).toBe(Array.contains(NAMED_MODES, mode));
    }),
);

it("serve names the local source, which Vite's own mode names cannot", () => {
  assert(sourceOfMode("serve")).toEqual(Option.some({ kind: "local" }));
});

it("the production mode, Vite's default, and the development mode name no source", () => {
  assert(sourceOfMode("production")).toEqual(Option.none());
  assert(sourceOfMode("development")).toEqual(Option.none());
  assert(sourceOfMode("")).toEqual(Option.none());
});

it.effect.prop("only cairn serve is polled", [Source], ([source]) =>
  Effect.sync(() => assert(loadsOnce(source)).toBe(source.kind !== "local")),
);

it("a test runs as cairn serve serves the viewer, and a stubbed source changes it", () => {
  assert(currentSource()).toEqual({ kind: "local" });
  assert(isDemoBuild()).toBe(false);
  vi.stubGlobal("__CAIRN_SOURCE__", "demo");
  assert(currentSource()).toEqual({ kind: "demo" });
  assert(isDemoBuild()).toBe(true);
  vi.unstubAllGlobals();
});

it.effect("the demo loads its bundled trace once and the local source loads nothing once", () =>
  Effect.gen(function* () {
    vi.stubGlobal("__CAIRN_SOURCE__", "demo");
    const demo = yield* loadTraceOnce();
    assert(demo).toEqual(demoTrace);
    vi.stubGlobal("__CAIRN_SOURCE__", "local");
    const local = yield* Effect.result(loadTraceOnce());
    assert(Result.isFailure(local)).toBe(true);
  }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals()))),
);

it.effect("a local load against a stub server shows that server's feature name", () =>
  Effect.gen(function* () {
    vi.stubGlobal("location", new URL("https://cairn.test/"));
    const body = encodeJson({ ...demoTrace, feature: "stub-server-feature" });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(body, { status: 200 })));
    const loaded = yield* pollTrace(TRACE_POLL_INTERVAL).pipe(
      Stream.provide(FetchHttpClient.layer),
      Stream.take(1),
      Stream.runCollect,
      Effect.timeout("5 seconds"),
    );
    assert(Array.map(loaded, featureOf)).toEqual(["stub-server-feature"]);
  }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals()))),
);

it.effect("the hosted and the demo sources poll nothing", () =>
  Effect.gen(function* () {
    const hosted = yield* Stream.runCollect(traceMessages(loadsOnce({ kind: "hosted" })));
    const demo = yield* Stream.runCollect(traceMessages(loadsOnce({ kind: "demo" })));
    assert([hosted, demo]).toEqual([[], []]);
  }),
);
