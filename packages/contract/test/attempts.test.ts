import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { Attempt, Event, FailureReason } from "../src/index.ts";

const line = { ts: "2026-11-29T00:00:00Z", taskId: "t1" };
const decode = Schema.decodeUnknownSync(Event);
const encode = Schema.encodeSync(Event);
const usage = { input: 2, cachedInput: 0, cacheWrite: null, output: 1, reasoning: null };

it("keeps status lines written before attempt reporting", () => {
  expect(decode({ ...line, status: "done" })).toMatchObject({
    status: "done",
    actor: "orchestrator",
  });
});

it.prop("retains the reason an attempt failed", [FailureReason], ([failure]) => {
  const event = decode({ ...line, status: "failed", failure });
  expect(decode(encode(event))).toMatchObject({ failure });
});

it("retains unknown cost and refuses negative token counts", () => {
  const event = {
    ...line,
    kind: "usage",
    purpose: "review",
    model: "model",
    reasoning: "high",
    session: "s_abc123",
    harness: { name: "codex", version: "1" },
    usage,
    cost: null,
    route: "subscription",
  };
  expect(encode(decode(event))).toMatchObject({ kind: "usage", usage, cost: null });
  expect(() => decode({ ...event, cost: 0 })).toThrow(/Subscription/);
  expect(decode({ ...event, route: "api", cost: 0 })).toMatchObject({ cost: 0 });
  expect(() => decode({ ...event, usage: { ...usage, input: -1 } })).toThrow(/input/);
});

it("allows an omitted or unknown status cost on subscription and refuses a dollar amount", () => {
  const status = { ...line, status: "done", route: "subscription" };
  expect(decode(status)).toMatchObject({ route: "subscription" });
  expect(decode({ ...status, cost: null })).toMatchObject({ cost: null });
  expect(() => decode({ ...status, cost: 1 })).toThrow(/Subscription/);
});

it.prop("subscription attempts always carry unknown per-attempt cost", [Attempt], ([attempt]) => {
  const subscription = { ...attempt, route: "subscription", cost: null, costSource: "unknown" };
  expect(Schema.is(Attempt)(subscription)).toBe(true);
  expect(Schema.is(Attempt)({ ...subscription, cost: 3 })).toBe(false);
  expect(Schema.is(Attempt)({ ...subscription, costSource: "reported" })).toBe(false);
  expect(
    Schema.is(Attempt)({ ...subscription, route: "api", cost: 3, costSource: "reported" }),
  ).toBe(true);
});
