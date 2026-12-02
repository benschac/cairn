import {
  SessionId,
  Sha,
  Trace,
  TraceDocument,
  isStatusEvent,
  type TraceTask,
} from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, DateTime, Effect, Schema, String, Struct } from "effect";

import { PublicTrace, publicTraceOf } from "../src/public-trace.ts";

// Marks planted in every private place of a generated trace. Generated text does not contain them,
// so finding one anywhere in the public form means a private value got through.
const MARK = "PRIVATE·SENTINEL·7f3a";
const SHA = Schema.decodeSync(Sha)("5e475e475e475e475e475e475e475e475e475e47");
const SESSION = Schema.decodeSync(SessionId)("s_sentinel7f3a");
const MARKS = [MARK, SHA, SESSION];

const plantedTask = (task: TraceTask) =>
  Struct.assign(task, {
    category: MARK,
    commits: Array.map(task.commits, (commit) =>
      Struct.assign(commit, {
        files: [MARK],
        parents: [SHA],
        session: SESSION,
        sha: SHA,
        subject: MARK,
      }),
    ),
    events: Array.map(task.events, (event) =>
      isStatusEvent(event)
        ? Struct.assign(event, { actor: `human:${MARK}` as const, detail: MARK })
        : Struct.assign(event, { detail: MARK, files: [MARK] }),
    ),
    files: [MARK],
    gate: Struct.assign(task.gate, {
      reasons: Array.append(task.gate.reasons, `path:${MARK}` as const),
    }),
    humanGate: Struct.assign(task.humanGate, {
      reasons: Array.append(task.humanGate.reasons, `path:${MARK}` as const),
    }),
    orderedAfter: Array.map(task.orderedAfter, (after) => Struct.assign(after, { reason: MARK })),
    sessions: [SESSION],
    worktree: MARK,
  });

/** `trace` with a mark in every field the public form leaves out, and in every value it hides. */
const planted = (trace: Trace): Trace =>
  Struct.assign(trace, {
    baseBranch: MARK,
    judgments: Array.map(trace.judgments, (judgment) => Struct.assign(judgment, { message: MARK })),
    notes: Array.map(trace.notes, (note) =>
      Struct.assign(note, { anchor: MARK, author: MARK, body: MARK, session: SESSION }),
    ),
    prd: Struct.assign(trace.prd, { markdown: MARK, path: MARK }),
    tasks: Array.map(trace.tasks, plantedTask),
    warnings: Array.map(trace.warnings, (warning) =>
      Struct.assign(warning, { message: MARK, sha: SHA }),
    ),
  });

/** The task fields the public form keeps as they are. */
const KEPT = ["branch", "id", "model", "parent", "reasoning", "status", "title"] as const;

const jsonText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect.prop(
  "no private field or value of a trace survives anywhere in its public form",
  [Trace],
  ([trace]) =>
    Effect.gen(function* () {
      const shown = yield* publicTraceOf(planted(trace));
      const text = yield* jsonText(shown);
      expect(Array.filter(MARKS, (mark) => String.includes(mark)(text))).toStrictEqual([]);
    }),
);

it.effect.prop(
  "the public form keeps the spec, each task's status, model, reasoning and stack, its commit count and whether it is gated",
  [Trace],
  ([trace]) =>
    Effect.gen(function* () {
      const shown = yield* publicTraceOf(trace);
      const spec = yield* Schema.encodeEffect(TraceDocument)(trace.spec);
      expect(shown.spec).toStrictEqual(spec);
      expect(
        Array.map(shown.tasks, (task) => [
          Struct.pick(task, KEPT),
          task.commitCount,
          task.gate,
          task.humanGate,
          Array.map(task.events, (event) => [event.status, event.ts]),
        ]),
      ).toStrictEqual(
        Array.map(trace.tasks, (task) => [
          Struct.pick(task, KEPT),
          Array.length(task.commits),
          {
            reasons: Array.filter(task.gate.reasons, (r) => r === "tag:human"),
            required: task.gate.required,
          },
          {
            reasons: Array.filter(task.humanGate.reasons, (r) => r === "tag:human"),
            required: task.humanGate.required,
          },
          Array.map(Array.filter(task.events, isStatusEvent), (event) => [
            event.status,
            DateTime.formatIso(event.ts),
          ]),
        ]),
      );
    }),
);

it.effect.prop(
  "the public form decodes as the public trace and carries no key it does not declare",
  [Trace],
  ([trace]) =>
    Effect.gen(function* () {
      const shown = yield* publicTraceOf(planted(trace));
      yield* Schema.decodeEffect(PublicTrace)(shown, { onExcessProperty: "error" });
    }),
);

it.effect.prop("stripping the public form again changes nothing", [Trace], ([trace]) =>
  Effect.gen(function* () {
    const once = yield* publicTraceOf(trace);
    const decoded = yield* Schema.decodeEffect(PublicTrace)(once);
    const twice = yield* Schema.encodeEffect(PublicTrace)(decoded);
    expect(twice).toStrictEqual(once);
  }),
);
