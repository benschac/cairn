import { schemaDocuments } from "../../../packages/contract/scripts/generate-schema.ts";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { commandPages, filePage } from "../scripts/reference.ts";
import { checkPages } from "../scripts/check-pages.ts";

it.layer(NodeServices.layer)("generated command reference", (t) => {
  t.effect("a new command and its flag appear from their definitions", () =>
    Effect.gen(function* () {
      const root = Command.make("prd").pipe(
        Command.withSubcommands([
          Command.make("fixture", {
            line: Flag.String("line").pipe(Flag.atLeast(0)),
            file: Flag.String("file").pipe(
              Flag.withAlias("f"),
              Flag.withAlias("filename"),
              Flag.withDefault("plan.md"),
            ),
          }).pipe(Command.withDescription("Read the fixture file")),
        ]),
      );
      const pages = yield* commandPages(root);
      expect(Array.map(pages, (page) => page.title)).toEqual(["prd fixture"]);
      expect(pages[0]?.markdown).toContain("Read the fixture file");
      expect(pages[0]?.markdown).toContain("`--file` -f, --filename");
      expect(pages[0]?.markdown).toMatch(/--line.*repeat 0–∞.*no/);
      expect(pages[0]?.markdown).toContain('"plan.md"');
    }),
  );
});

it.effect("a guide naming a removed command reports the file and line", () =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(
      checkPages([{ file: "guide.md", markdown: "# Guide\nUse `prd removed`." }], ["plan"]),
    );
    expect(failure.message).toBe("guide.md:2 names prd removed, which no longer exists");
  }),
);

it.effect("a guide's fenced command and a missing subcommand report the file and line", () =>
  Effect.gen(function* () {
    const paths = ["plan", "session", "session put"];
    const check = (markdown: string) =>
      Effect.flip(checkPages([{ file: "guide.md", markdown }], paths)).pipe(
        Effect.map((failure) => failure.message),
      );
    const messages = yield* Effect.forEach(
      [
        "# Guide\n```sh\n$ pnpm prd nope --x\n```",
        "# Guide\n```sh\ncat log | prd session nope\n```",
        "# Guide\nRun `prd session nope`.",
      ],
      check,
    );
    expect(messages).toEqual([
      "guide.md:3 names prd nope, which no longer exists",
      "guide.md:3 names prd session nope, which no longer exists",
      "guide.md:2 names prd session nope, which no longer exists",
    ]);
    yield* checkPages(
      [
        {
          file: "guide.md",
          markdown: "# Guide\n```sh\nprd session put --task t1\nprd plan prd.md\n```\nprd nope",
        },
      ],
      paths,
    );
  }),
);

it("a fixture schema field and its default appear in the table", () => {
  const result = filePage("fixture", "fixture.json", {
    properties: {
      retries: { type: "integer", default: 3, description: "Retry count" },
      queue: { type: "string" },
    },
    required: ["retries"],
  });
  expect(result.page.markdown).toContain("| `retries` | integer | yes | 3 | Retry count |");
  expect(result.warnings).toEqual(["fixture.json: queue has no description"]);
});

it("every field of config.json has a description", () => {
  const { page, warnings } = filePage(
    "config",
    "config.json",
    schemaDocuments["config.schema.json"],
  );
  expect(warnings).toEqual([]);
  // A map's values are documented too: the per-task limits under attempts.tasks.
  expect(page.markdown).toContain("| `attempts.tasks.<key>.maxAttempts` |");
  expect(page.markdown).toContain("| `attempts.tasks.<key>.maxCostUsd` |");
});

it("documents nested local references and union fields without serializing schemas into type cells", () => {
  const { page } = filePage("fixture", "fixture.json", {
    properties: { answer: { oneOf: [{ $ref: "#/$defs/score" }, { type: "string" }] } },
    $defs: {
      score: {
        type: "object",
        properties: { probability: { type: "number" } },
        required: ["probability"],
      },
    },
  });
  expect(page.markdown).toContain("score or string");
  expect(page.markdown).toContain("| `answer (variant 1).probability` | number | yes |");
  expect(page.markdown).not.toContain('"properties"');
});

it("renders contract event status choices and nested judgment probabilities", () => {
  const event = filePage("events", "events.jsonl", schemaDocuments["event.schema.json"]);
  const judgments = filePage(
    "judgments",
    "judgments.json",
    schemaDocuments["judgments.schema.json"],
  );
  expect(event.page.markdown).toContain('"blocked_on_human"');
  expect(event.page.markdown).toContain(
    '| `(variant 1).actor` | "orchestrator" or string | no | "orchestrator" |',
  );
  expect(event.page.markdown).toContain("| `(variant 1).v` | 1 | no | 1 |");
  expect(event.page.markdown).toContain('| `(variant 2).kind` | "usage" | yes |');
  expect(judgments.page.markdown).toMatch(/judgments\[\]\.answer \(variant \d+\)\.probability/);
});

it("shows typed maps and identifies the trace response's producers", () => {
  const config = filePage("config", "config.json", schemaDocuments["config.schema.json"]);
  expect(config.page.markdown).toContain("| `judge.models` | map of string |");
  const trace = filePage("trace", "trace.json", schemaDocuments["trace.schema.json"]);
  expect(trace.page.title).toBe("Trace response");
  expect(trace.page.markdown).toContain("`prd status --json`");
  expect(trace.page.markdown).toContain("`/api/trace`");
});
