import { McpSchema } from "effect/ai";
import { layer as gitLayer } from "../src/git-live.ts";
import { JudgeFlagged } from "../src/commands/judge.ts";
import { JudgeError } from "../src/judge.ts";
import { toolFailure } from "../src/operations/tool-error.ts";
import { expect, it } from "@effect/vitest";
import { NoteId, StatsReport } from "@prddd/contract";
import {
  Array,
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Stdio,
  String,
  Struct,
} from "effect";
import { TestConsole } from "effect/testing";
import { LocalViewer } from "../src/operations/serve.ts";
import { tools } from "../src/mcp/tools.ts";
import { TraceStore } from "../src/trace-store.ts";
import { cliLeg, sandbox, withPlatform } from "./equivalence.ts";

it.effect(
  "link, judge, stats and notes have equivalent CLI and MCP behavior in a local checkout",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stdio = yield* Stdio.Stdio;
      const cli = (args: ReadonlyArray<string>) =>
        cliLeg(args).pipe(
          Effect.provide(repo.checkout),
          Effect.provideService(
            Stdio.Stdio,
            Struct.assign(stdio, { args: Effect.succeed(Array.prepend(args, "prd")) }),
          ),
        );
      yield* repo.seed("# Store {#prd.store}\n", "# Store {#spec.store}\n", true);
      yield* fs.writeFileString(path.join(repo.root, ".cairn", "events.jsonl"), "");
      expect(
        Array.findFirst(tools, (t) => t.descriptor.name === "note_add").pipe(Option.getOrThrow)
          .effects,
      ).toEqual(["local-write", "model-cost"]);
      const messages: string[] = [];
      const call = (name: string, input: unknown) => {
        const tool = Option.getOrThrow(Array.findFirst(tools, (t) => t.descriptor.name === name));
        type Services = Effect.Services<ReturnType<(typeof tools)[number]["call"]>>;
        const request: Effect.Effect<McpSchema.CallToolResult, never, Services> = tool.call(
          input,
          (msg) =>
            Effect.sync(() => {
              messages.push(msg);
            }),
        );
        return request.pipe(
          Effect.provide(
            LocalViewer.layer.pipe(
              Layer.provideMerge(Layer.merge(repo.checkout, gitLayer(repo.root))),
            ),
          ),
        );
      };
      const last = TestConsole.logLines.pipe(
        Effect.map((lines) => Option.getOrThrow(Array.last(lines))),
      );
      yield* cli(["link", "t1", "--base", ""]);
      const printed = yield* last;
      const linked = yield* call("link", { steps: [{ task: "t1" }], base: "" });
      expect(linked.structuredContent).toEqual({ path: printed, url: printed });
      expect(linked.content).toEqual([expect.objectContaining({ type: "text", text: printed })]);
      const failure = yield* Effect.flip(cli(["link", "t999"]));
      const invalid = yield* call("link", { steps: [{ task: "t999" }], base: null });
      expect(invalid.structuredContent).toMatchObject({
        code: "invalid-link",
        message: "unknown task t999",
      });
      expect(failure).toMatchObject({ code: "invalid-link", message: "unknown task t999" });
      const noteFailure = yield* Effect.flip(
        cli(["note", "add", "--author", "human:Ada", "--body", "lost", "--kind", "note", "t999"]),
      );
      const noteInvalid = yield* call("note_add", {
        kind: "note",
        author: "human:Ada",
        session: null,
        body: "lost",
        anchor: [{ task: "t999" }],
      });
      expect(noteFailure).toMatchObject({ code: "invalid-link", message: "unknown task t999" });
      expect(noteInvalid.structuredContent).toMatchObject({
        code: "invalid-link",
        message: "unknown task t999",
      });
      yield* cli(["judge"]);
      // Progress is a line on standard error in the CLI, so standard output keeps only results.
      const notice = yield* TestConsole.errorLines.pipe(
        Effect.map((lines) => Option.getOrThrow(Array.last(lines))),
      );
      const stdout = yield* TestConsole.logLines;
      expect(stdout).not.toContain(notice);
      const skipped = yield* Schema.decodeUnknownEffect(Schema.String)(notice);
      const judged = yield* call("judge", { fresh: false, strict: true });
      expect(judged.structuredContent).toEqual({ flags: 0, judgments: [] });
      expect(messages).toContain(skipped);
      // One text block: the skipped notice folded into the summary.
      expect(judged.content).toEqual([
        expect.objectContaining({ type: "text", text: `${skipped}\nJudgments: 0, flags: 0.` }),
      ]);
      yield* cli(["stats", "--json"]);
      const text = yield* last;
      const report = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(StatsReport))(text);
      const stats = yield* call("stats", { category: null, since: null });
      expect(stats.structuredContent).toEqual(report);
      expect(stats.content).toEqual([
        expect.objectContaining({
          type: "text",
          text: `Groups: ${Array.length(report.groups)}, routed: ${Array.length(report.routed)}, shadow: ${Array.length(report.shadow)}.`,
        }),
      ]);
      yield* cli([
        "note",
        "add",
        "--author",
        "human:Ada",
        "--body",
        "same body",
        "--kind",
        "note",
        "t1",
      ]);
      const logged = yield* last;
      const saved = yield* Schema.decodeUnknownEffect(Schema.String)(logged);
      const cliId = yield* Schema.decodeUnknownEffect(NoteId)(
        Option.getOrThrow(Array.head(String.split(saved, " "))),
      );
      const made = yield* call("note_add", {
        kind: "note",
        author: "human:Ada",
        session: null,
        body: "same body",
        anchor: [{ task: "t1" }],
      });
      const note = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ id: NoteId, link: Schema.String }),
      )(made.structuredContent);
      expect(note.link).toBe("http://localhost:4310/note/" + note.id);
      expect(made.content).toEqual([
        expect.objectContaining({ type: "text", text: `${note.id} ${note.link}` }),
      ]);
      yield* cli(["note", "resolve", cliId]);
      const resolved = yield* call("note_resolve", { id: note.id });
      expect(resolved.structuredContent).toEqual({ id: note.id });
      expect(resolved.content).toEqual([
        expect.objectContaining({ type: "text", text: `${note.id} resolved` }),
      ]);
      const records = yield* Effect.flatMap(TraceStore, (store) => store.notes).pipe(
        Effect.provide(TraceStore.layer.pipe(Layer.provideMerge(repo.checkout))),
      );
      expect(records).toHaveLength(2);
      expect(
        Array.every(
          records,
          (record) =>
            record.status === "resolved" &&
            record.author === "human:Ada" &&
            record.body === "same body" &&
            record.label === null &&
            record.task === "t1",
        ),
      ).toBe(true);
      expect(records[0]?.anchor).toEqual(records[1]?.anchor);
      const privateText = "sensitive-fixture-value";
      yield* fs.writeFileString(
        path.join(repo.root, ".cairn", "config.json"),
        '{"planner":{"source":"' + privateText + '"}}',
      );
      const refused = yield* call("stats", { category: null, since: null });
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({
        code: "malformed-file",
        field: "planner.source",
      });
      expect(refused.content).toContainEqual(
        expect.objectContaining({ text: expect.not.stringContaining(privateText) }),
      );
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))), withPlatform),
  60_000,
);

it.effect(
  "an unset judge.gatewayTokenEnv variable is named on both the CLI and MCP legs",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stdio = yield* Stdio.Stdio;
      yield* repo.seed("# Store {#prd.store}\n", "# Store {#spec.store}\n", true);
      yield* fs.writeFileString(
        path.join(repo.root, ".cairn", "config.json"),
        '{"judge":{"gatewayTokenEnv":"PRDDD_TEST_GATEWAY_TOKEN","baseUrl":"https://gateway.example.test"}}',
      );
      const failure = yield* Effect.flip(
        cliLeg(["judge"]).pipe(
          Effect.provide(repo.checkout),
          Effect.provideService(
            Stdio.Stdio,
            Struct.assign(stdio, { args: Effect.succeed(["prd", "judge"]) }),
          ),
        ),
      );
      expect(failure).toMatchObject({ code: "judge-failed" });
      expect(failure.message).toContain("PRDDD_TEST_GATEWAY_TOKEN is not set");
      const tool = Option.getOrThrow(Array.findFirst(tools, (t) => t.descriptor.name === "judge"));
      type Services = Effect.Services<ReturnType<(typeof tools)[number]["call"]>>;
      const request: Effect.Effect<McpSchema.CallToolResult, never, Services> = tool.call(
        { fresh: false, strict: false },
        () => Effect.void,
      );
      const result = yield* request.pipe(
        Effect.provide(
          LocalViewer.layer.pipe(
            Layer.provideMerge(Layer.merge(repo.checkout, gitLayer(repo.root))),
          ),
        ),
      );
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        code: "judge-failed",
        message: expect.stringContaining("PRDDD_TEST_GATEWAY_TOKEN is not set"),
      });
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))), withPlatform),
  60_000,
);

it.effect(
  "a since that is not an ISO date is invalid-input naming since on both legs",
  () =>
    Effect.gen(function* () {
      const repo = yield* sandbox;
      const stdio = yield* Stdio.Stdio;
      yield* repo.seed("# Store {#prd.store}\n", "# Store {#spec.store}\n", true);
      const args = ["stats", "--since", "yesterday"];
      const failure = yield* Effect.flip(
        cliLeg(args).pipe(
          Effect.provide(repo.checkout),
          Effect.provideService(
            Stdio.Stdio,
            Struct.assign(stdio, { args: Effect.succeed(Array.prepend(args, "prd")) }),
          ),
        ),
      );
      const tool = Option.getOrThrow(Array.findFirst(tools, (t) => t.descriptor.name === "stats"));
      type Services = Effect.Services<ReturnType<(typeof tools)[number]["call"]>>;
      const request: Effect.Effect<McpSchema.CallToolResult, never, Services> = tool.call(
        { category: null, since: "yesterday" },
        () => Effect.void,
      );
      const result = yield* request.pipe(
        Effect.provide(
          LocalViewer.layer.pipe(
            Layer.provideMerge(Layer.merge(repo.checkout, gitLayer(repo.root))),
          ),
        ),
      );
      const refused = {
        code: "invalid-input",
        field: "since",
        message: "since must be an ISO date",
      };
      expect(failure).toMatchObject(refused);
      expect(result.structuredContent).toMatchObject(refused);
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))), withPlatform),
  60_000,
);

it("preserves the strict flag error and withholds provider details from tool failures", () => {
  const mask = toolFailure("judge-failed", "Check the judge configuration.");
  const strict = mask(new JudgeFlagged({ flags: 2 }));
  expect(strict.operationError().code).toBe("judge-flagged");
  const hidden = mask(new JudgeError({ reason: "sentinel-for-private-provider-details" }));
  expect(hidden.message).not.toContain("sentinel-for-private-provider-details");
  expect(hidden.operationError().code).toBe("judge-failed");
});
