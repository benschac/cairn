import { expect, it } from "@effect/vitest";
import { DateTime, Exit, Schema, Struct } from "effect";

import { Actor, Event, EventJson, StatusEvent } from "../src/events.ts";
import { Reasoning, TaskStatus } from "../src/index.ts";

const encode = Schema.encodeSync(EventJson);
const encodeFields = Schema.encodeSync(StatusEvent);
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(StatusEvent));
const decodeExit = Schema.decodeUnknownExit(EventJson);
const toJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const line = (fields: Record<string, unknown>) =>
  toJson({ status: "running", taskId: "t1", ts: "2026-01-02T03:04:05.000Z", ...fields });

it.prop("an event survives a round trip through a JSON line", [Event], ([event]) => {
  expect(Schema.decodeUnknownSync(EventJson)(encode(event))).toEqual(event);
});

it.prop(
  "a line without v or actor decodes with v 1 and the orchestrator",
  [StatusEvent],
  ([event]) => {
    const bare = Struct.omit(encodeFields(event), ["actor", "v"]);
    expect(decode(toJson(bare))).toEqual({ ...event, actor: "orchestrator", v: 1 });
  },
);

it.prop("model and reasoning on a running event are kept", [Reasoning], ([reasoning]) => {
  const event = decode(line({ model: "sonnet", reasoning }));
  expect(event.model).toBe("sonnet");
  expect(event.reasoning).toBe(reasoning);
});

it("a conflict line decodes with v 1 and no actor, and refuses a score above 1", () => {
  const conflict = {
    action: "restack",
    conflicted: true,
    detail: "restacked onto t12, conflicted in lint.ts",
    files: ["packages/core/src/lint.ts"],
    first: null,
    kind: "conflict",
    other: "t12",
    score: 0.72,
    taskId: "t15",
    ts: "2026-01-02T03:04:05.000Z",
  };
  const decoded = Schema.decodeUnknownSync(EventJson)(toJson(conflict));
  expect(decoded).toMatchObject({ action: "restack", conflicted: true, kind: "conflict", v: 1 });
  expect("actor" in decoded).toBe(false);
  expect(Exit.isFailure(decodeExit(toJson(Struct.assign(conflict, { score: 1.5 }))))).toBe(true);
});

it("a line without model or reasoning decodes without them", () => {
  const event = decode(line({}));
  expect("model" in event).toBe(false);
  expect("reasoning" in event).toBe(false);
});

it("an old event without replacedBy decodes without it, and a person's break-up keeps it", () => {
  expect("replacedBy" in decode(line({ status: "failed" }))).toBe(false);
  expect(
    decode(line({ actor: "human:Ada", replacedBy: ["t2", "t3"], status: "failed" })).replacedBy,
  ).toEqual(["t2", "t3"]);
});

it("ts decodes to the instant it names", () => {
  expect(DateTime.formatIso(decode(line({})).ts)).toBe("2026-01-02T03:04:05.000Z");
});

it.prop("every status decodes", [TaskStatus], ([status]) => {
  expect(decode(line({ status })).status).toBe(status);
});

it.prop("every actor is kept", [Actor], ([actor]) => {
  expect(decode(line({ actor })).actor).toBe(actor);
});

it.prop("an actor that is not one of the three forms is refused", [Schema.String], ([actor]) => {
  if (Schema.is(Actor)(actor)) return;
  expect(Exit.isFailure(decodeExit(line({ actor })))).toBe(true);
});

it.each([
  line({ actor: "robot:x" }),
  line({ actor: "human" }),
  line({ v: 2 }),
  line({ ts: "yesterday" }),
  line({ taskId: "" }),
  line({ status: "nope" }),
  line({ detail: 5 }),
  line({ model: "" }),
  line({ reasoning: "extreme" }),
  line({ replacedBy: "t2" }),
  line({ replacedBy: [""] }),
  "not json",
])("refuses %s", (bad) => {
  expect(Exit.isFailure(decodeExit(bad))).toBe(true);
});
