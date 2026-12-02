import { JUDGING_SKIPPED_PREFIX } from "../commands/plan.ts";
import { liveJudgeOperation } from "../operations/judge.ts";
import { statsOperation } from "../operations/stats.ts";
import { briefOperation } from "../operations/brief.ts";
import { liveLinkOperation } from "../operations/link.ts";
import { liveNoteAddOperation, liveNoteResolveOperation } from "../operations/note.ts";
import { OperationError } from "@prddd/contract";
import type { Operation, Operational, OperationEffect, PlanResult } from "@prddd/contract";
import { Array, Effect, Match, Schema, String } from "effect";
import { McpSchema } from "effect/ai";
import { idsOperation } from "../operations/ids.ts";
import { initOperation } from "../operations/init.ts";
import { lintOperation } from "../operations/lint.ts";
import {
  livePlanOperation,
  livePlanContinueOperation,
  livePlanAcceptOperation,
} from "../operations/plan.ts";
import { serveStartOperation, serveStopOperation } from "../operations/serve.ts";
import { statusOperation } from "../operations/status.ts";
import { runOperation } from "../operations/run.ts";

/** What a planning call returns, in a line: the decision to answer and how, or what it wrote. */
const planSummary = (result: PlanResult): string =>
  Match.value(result).pipe(
    Match.discriminatorsExhaustive("kind")({
      "needs-decision": ({ decision, checkpoint, continueWith }) =>
        `Decision ${decision} waits at the ${checkpoint} checkpoint. ${continueWith}`,
      done: ({ wrote, warnings }) =>
        `Wrote ${Array.join(wrote, ", ")}; warnings: ${Array.length(warnings)}.`,
      stopped: ({ message }) => message,
      "dry-run": ({ totals }) => totals,
    }),
  );

const sentences = {
  read: "Reads only.",
  "local-write": "Writes files in .cairn/.",
  "model-cost": "Calls a model, which can cost money or subscription allowance.",
  "external-write": "Writes outside this machine.",
} satisfies Record<OperationEffect, string>;

const jsonSchema = (schema: Schema.Top, onExcessProperty: "ignore" | "error" = "ignore") => {
  const document = Schema.toJsonSchemaDocument(schema, {
    referencePolicy: () => undefined,
    onExcessProperty,
  });
  return { ...document.schema, $defs: document.definitions };
};

const tool = <I extends Schema.Top, O extends Schema.Top, R>(
  operation: Operation<I, O> & {
    readonly run: (input: I["Type"]) => Effect.Effect<O["Type"], Operational, R>;
  },
  summary?: (result: O["Type"]) => string,
) => {
  const { name, command, effects, description, input, output } = operation;
  const descriptor = new McpSchema.Tool({
    name: String.replaceAll("-", "_")(name),
    description: `${description}. ${Array.join(
      Array.map(effects, (effect) => sentences[effect]),
      " ",
    )}`,
    inputSchema: Schema.decodeUnknownSync(McpSchema.ToolJson)(jsonSchema(input, "error")),
    outputSchema: Schema.decodeSync(McpSchema.ToolOutputJson)({
      type: "object",
      ...jsonSchema(Schema.Union([output, OperationError])),
    }),
    annotations: {
      readOnlyHint: Array.every(effects, (effect) => effect === "read"),
      destructiveHint: false,
      idempotentHint: name === "ids" || Array.every(effects, (effect) => effect === "read"),
      openWorldHint: Array.some(
        effects,
        (effect) => effect === "model-cost" || effect === "external-write",
      ),
    },
    _meta: { "prddd/effects": effects, "prddd/command": command },
  });
  const call = (
    payload: unknown,
    progress: NonNullable<Parameters<typeof runOperation>[2]>,
    legacy = false,
  ) =>
    Effect.gen(function* () {
      let skipped: string | undefined;
      const value = yield* runOperation(operation, payload, (message, done, total) => {
        if (name === "judge" && String.startsWith(JUDGING_SKIPPED_PREFIX)(message))
          skipped = message;
        return progress(message, done, total);
      });
      const structuredContent = yield* Schema.encodeEffect(output)(value).pipe(Effect.orDie);
      // A client that reads structured content gets one short summary, and a skipped judge's
      // notice in it. A 2025-03-26 client, which cannot, gets the whole result as JSON, which
      // stays parseable, and a skipped judge's notice as a second block, so it can tell a
      // skipped review from a clean one.
      const summarized = !legacy && summary !== undefined;
      const text = summarized
        ? Array.join(Array.append(skipped === undefined ? [] : [skipped], summary(value)), "\n")
        : yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(structuredContent).pipe(
            Effect.orDie,
          );
      return new McpSchema.CallToolResult({
        structuredContent,
        content: Array.map(
          Array.appendAll([text], skipped !== undefined && !summarized ? [skipped] : []),
          (block) => McpSchema.TextContent.make({ text: block }),
        ),
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          new McpSchema.CallToolResult({
            isError: true,
            structuredContent: error,
            content: [McpSchema.TextContent.make({ text: `${error.message}\n${error.hint}` })],
          }),
        ),
      ),
    );
  return { descriptor, call, effects, command };
};

export const tools = [
  tool(initOperation),
  tool(
    idsOperation,
    ({ added, missing }) => `IDs added: ${Array.length(added)}, missing: ${missing}.`,
  ),
  tool(
    lintOperation,
    ({ errors, warnings }) => `Lint found ${errors} errors and ${warnings} warnings.`,
  ),
  tool(livePlanOperation, planSummary),
  tool(livePlanContinueOperation, planSummary),
  tool(livePlanAcceptOperation, ({ wrote }) => `Wrote ${Array.join(wrote, ", ")}.`),
  tool(statusOperation, ({ trace, needsHuman }) =>
    Array.join(
      Array.appendAll(
        Array.prepend(
          Array.map(needsHuman, (gate) => gate.action),
          `Tasks: ${Array.length(trace.tasks)}, pending human gates: ${Array.length(needsHuman)}.`,
        ),
        Array.map(
          Array.filter(trace.warnings, (warning) => warning.kind === "interrupted-operation"),
          (warning) => warning.message,
        ),
      ),
      "\n",
    ),
  ),
  tool(
    liveJudgeOperation,
    ({ judgments, flags }) => `Judgments: ${Array.length(judgments)}, flags: ${flags}.`,
  ),
  tool(
    statsOperation,
    ({ groups, routed, shadow }) =>
      `Groups: ${Array.length(groups)}, routed: ${Array.length(routed)}, shadow: ${Array.length(shadow)}.`,
  ),
  tool(liveLinkOperation, ({ url }) => url),
  // The brief is what the agent reads, so it is the whole text of the answer.
  tool(briefOperation, ({ markdown, tasks }) =>
    Array.isReadonlyArrayEmpty(tasks) ? "Every task named has landed." : markdown,
  ),
  tool(liveNoteAddOperation, ({ id, link }) => `${id} ${link}`),
  tool(liveNoteResolveOperation, ({ id }) => `${id} resolved`),
  tool(serveStartOperation),
  tool(serveStopOperation),
];
