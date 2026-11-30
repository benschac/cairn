import { OperationError } from "@prddd/contract";
import type { Operation, Operational, OperationEffect } from "@prddd/contract";
import { Array, Effect, Schema, String } from "effect";
import { McpSchema } from "effect/ai";
import { idsOperation } from "../operations/ids.ts";
import { initOperation } from "../operations/init.ts";
import { lintOperation } from "../operations/lint.ts";
import {
  livePlanOperation,
  livePlanContinueOperation,
  livePlanAcceptOperation,
} from "../operations/plan.ts";
import { statusOperation } from "../operations/status.ts";
import { runOperation } from "../operations/run.ts";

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
    _meta: { "cairn/effects": effects, "cairn/command": command },
  });
  const call = (
    payload: unknown,
    progress: NonNullable<Parameters<typeof runOperation>[2]>,
    textOnly = false,
  ) =>
    runOperation(operation, payload, progress).pipe(
      Effect.flatMap((value) => Schema.encodeEffect(output)(value).pipe(Effect.orDie)),
      Effect.match({
        onSuccess: (structuredContent) =>
          new McpSchema.CallToolResult({
            structuredContent,
            content: [
              McpSchema.TextContent.make({
                text: textOnly
                  ? Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))(structuredContent)
                  : `${command} completed.`,
              }),
            ],
          }),
        onFailure: (error) =>
          new McpSchema.CallToolResult({
            isError: true,
            structuredContent: error,
            content: [McpSchema.TextContent.make({ text: `${error.message}\n${error.hint}` })],
          }),
      }),
    );
  return { descriptor, call, effects, command };
};

export const tools = [
  tool(initOperation),
  tool(idsOperation),
  tool(lintOperation),
  tool(livePlanOperation),
  tool(livePlanContinueOperation),
  tool(livePlanAcceptOperation),
  tool(statusOperation),
];
