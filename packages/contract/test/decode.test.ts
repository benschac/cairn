import { expect, it } from "@effect/vitest";
import { Option, Result, Schema } from "effect";

import { DecodeError, decodeFile } from "../src/index.ts";

const Doc = Schema.Struct({
  name: Schema.String,
  inner: Schema.Struct({ count: Schema.Int }),
});

const failure = (input: unknown, line?: number) =>
  Result.match(
    decodeFile(Doc, { file: ".cairn/x.json", ...(line === undefined ? {} : { line }) })(input),
    {
      onFailure: (error) => error,
      onSuccess: () => undefined,
    },
  );

it.prop("a value the schema accepts decodes", [Doc], ([doc]) => {
  expect(decodeFile(Doc, { file: "f" })(doc)).toEqual(Result.succeed(doc));
});

it.prop(
  "a refusal names the file and the line it was given",
  [Schema.Int.check(Schema.isGreaterThan(0))],
  ([line]) => {
    const error = failure({ name: "a", inner: { count: "x" } }, line);
    expect(error).toBeInstanceOf(DecodeError);
    expect(error?.file).toBe(".cairn/x.json");
    expect(error?.line).toEqual(Option.some(line));
  },
);

it("a refusal in a nested field names its path", () => {
  expect(failure({ name: "a", inner: { count: "x" } })?.path).toBe("inner.count");
});

it("a missing top-level field names that field, and no line is none", () => {
  const error = failure({ inner: { count: 1 } });
  expect(error?.path).toBe("name");
  expect(error?.line).toEqual(Option.none());
});

it("a value that is not an object has an empty path", () => {
  expect(failure(3)?.path).toBe("");
});

it("a union names the field of the variant that nearly matched", () => {
  const Event = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("status"), state: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("usage"), model: Schema.String }),
  ]);
  const result = decodeFile(Event, { file: "events.jsonl", line: 2 })({ kind: "usage", model: 3 });
  expect(Result.isFailure(result) ? result.failure.path : "decoded").toBe("model");
});

it("a key with a dot in it is bracketed", () => {
  const Keyed = Schema.Struct({ hashes: Schema.Record(Schema.String, Schema.Int) });
  const result = decodeFile(Keyed, { file: "f" })({ hashes: { "prd.a": "x" } });
  expect(Result.isFailure(result) ? result.failure.path : "decoded").toBe("hashes.[prd.a]");
});

it("a line that is not a positive integer is dropped, not thrown on", () => {
  expect(failure({ name: "a", inner: { count: "x" } }, 1.5)?.line).toEqual(Option.none());
  // Lines count from 1.
  expect(failure({ name: "a", inner: { count: "x" } }, 0)?.line).toEqual(Option.none());
  expect(failure({ name: "a", inner: { count: "x" } }, -3)?.line).toEqual(Option.none());
});
