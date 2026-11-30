import { schemaDocuments } from "../../../packages/contract/scripts/generate-schema.ts";
import { withDocumentedDefault } from "../../../packages/cli/src/flag-default.ts";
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
            file: Flag.String("file").pipe(withDocumentedDefault("plan.md", "Read a file")),
          }).pipe(Command.withDescription("Read the fixture file")),
        ]),
      );
      const pages = yield* commandPages(root);
      expect(Array.map(pages, (page) => page.title)).toEqual(["prd fixture"]);
      expect(pages[0]?.markdown).toContain("Read the fixture file");
      expect(pages[0]?.markdown).toContain("--file");
      expect(pages[0]?.markdown).toContain("default: plan.md");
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
  expect(judgments.page.markdown).toMatch(/judgments\[\]\.answer \(variant \d+\)\.probability/);
});
