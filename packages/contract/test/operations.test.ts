import { expect, it } from "@effect/vitest";
import { Array, Option, Record, Schema, String } from "effect";

import { Finding, humanOnly, OperationError, operations } from "../src/operations.ts";

it("keeps human-only commands outside the operation registry", () => {
  Array.forEach(Record.values(operations), (op) => {
    const names: Readonly<Record<string, string>> = {
      "plan-continue": "plan --continue",
      "plan-accept": "plan --accept",
      "serve-start": "serve",
      "serve-stop": "serve",
      stats: "stats --json",
      "note-add": "note add",
      "note-resolve": "note resolve",
    };
    const cliName = Option.getOrElse(Record.get(names, op.name), () => op.name);
    expect(op.command).toBe(`prd ${cliName}`);
    expect(Array.some(humanOnly, (name) => String.startsWith(`prd ${name}`)(op.command))).toBe(
      false,
    );
  });
});
it("keeps finding locations nullable on the wire and rejects malformed status input", () => {
  const location = {
    file: "manifest.json",
    line: null,
    message: "unknown ref",
    rule: "unknown-section",
    severity: "error",
  } as const;
  const finding = Schema.decodeSync(Finding)(location);
  expect(finding.line).toEqual(Option.none());
  expect(Schema.encodeSync(Finding)(finding)).toEqual(location);
  expect(Schema.is(operations.status.input)({ task: "" })).toBe(false);
  expect(Schema.is(operations.status.input)({ task: null })).toBe(true);
  expect(Schema.is(OperationError)({ message: "failed" })).toBe(false);
});

it("accepts only an object with the agentFiles flag as init input", () => {
  Array.forEach([true, false], (agentFiles) =>
    expect(Schema.is(operations.init.input)({ agentFiles })).toBe(true),
  );
  Array.forEach([false, 0, "input", [], {}, { agentFiles: "yes" }], (input) =>
    expect(Schema.is(operations.init.input)(input)).toBe(false),
  );
});
