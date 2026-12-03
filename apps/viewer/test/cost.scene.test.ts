import { UiStruct } from "@effect/ui";
import {
  PrdSectionId,
  SessionId,
  TaskId,
  type AllowanceShare,
  type SessionUsage,
  type Trace,
  type UsageEstimate,
} from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, DateTime, Effect, Option, Record, Schema, String, pipe } from "effect";
import { readFileSync } from "node:fs";

import { demoTrace } from "../src/demo.ts";
import { Screen, TraceData } from "../src/model.ts";
import {
  attr,
  both,
  containing,
  data,
  detailDividerRunning,
  focusedHeading,
  inside,
  loaded,
  pushedUrl,
  readerMounted,
  tag,
  viewerScene,
  type ViewerSteps,
} from "./fixtures.ts";

const SPEC = "spec.planning.again";
const PRD = PrdSectionId.make("prd.planning.again");
const A = Schema.decodeSync(TaskId)("t112");
const B = Schema.decodeSync(TaskId)("t113");

const estimateOf = (usd: number | null, calls = 2): UsageEstimate => ({
  assumptions: ["Cached input is priced at the cached rate."],
  coverage: { calls, priced: usd === null ? 0 : calls },
  excluded: ["Web search is not priced."],
  sources: [{ effective: "2026-11-01", model: "sonnet", source: "anthropic.com/pricing" }],
  usd,
});

const sessionOf = (id: string, usd: number, share = 1): SessionUsage => ({
  billed: null,
  byModel: [
    {
      cacheWrite: null,
      cachedInput: 4000,
      input: 1000,
      model: "sonnet",
      output: 500,
      reasoning: "high",
      reasoningTokens: null,
    },
  ],
  estimate: estimateOf(usd),
  purpose: "attempt",
  session: Schema.decodeSync(SessionId)(id),
  share,
});

const allowance: AllowanceShare = {
  allowance: "codex-pro",
  label: "codex-pro weekly",
  note: "",
  percent: 3,
  resetsAt: DateTime.makeUnsafe("2026-12-05T00:00:00Z"),
};

/** The demo trace with the two tasks of one spec card given these sessions, and no commits to fetch. */
const tracedWith = (usage: Record.ReadonlyRecord<string, ReadonlyArray<SessionUsage>>): Trace => ({
  ...demoTrace,
  tasks: Array.map(demoTrace.tasks, (task) =>
    task.id === A || task.id === B
      ? UiStruct.evolve(task, {
          commits: () => [],
          usage: (before) => {
            const sessions = Option.getOrElse(Record.get(usage, task.id), () => []);
            return UiStruct.evolve(before, {
              allowance: () => (task.id === A ? [allowance] : []),
              // The estimate of a task is the sum of its sessions' shares, counting a repeat twice.
              apiEstimate: () =>
                estimateOf(
                  Array.match(sessions, {
                    onEmpty: () => null,
                    onNonEmpty: (some) =>
                      Array.reduce(
                        some,
                        0,
                        (sum, each) => sum + (each.estimate.usd ?? 0) * each.share,
                      ),
                  }),
                  2 * Array.length(sessions),
                ),
              sessions: () => sessions,
            });
          },
        })
      : task,
  ),
});

const readingOf = (trace: Trace) =>
  UiStruct.evolve(loaded, {
    screen: () => Screen.Reader(),
    trace: () => TraceData.Success({ data: trace }),
  });

const pinned = (s: ViewerSteps) =>
  s.pipe(readerMounted).click(data("status-line", PRD)).pipe(pushedUrl);
const opens = (s: ViewerSteps) => s.pipe(pushedUrl, focusedHeading, detailDividerRunning);

const card = data("spec", SPEC);
const cardTotal = inside(card, data("card-cost"));
const rowCost = (id: string) => data("task-cost", id);
const panel = data("detail");
const summary = inside(panel, data("usage-summary"));
const sessions = inside(panel, data("cost-session"));

const priced = tracedWith({
  [A]: [sessionOf("s_aaaaaa", 0.3), sessionOf("s_bbbbbb", 0.12)],
  [B]: [sessionOf("s_cccccc", 0.2, 0.5)],
});

it.effect("a row's estimate opens its detail with the breakdown, which adds up to the card", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(readingOf(priced));
    s.pipe(pinned)
      .expect(rowCost(A))
      .toHaveText("API est. $0.42")
      .expect(rowCost(B))
      .toHaveText("API est. $0.10")
      .expect(cardTotal)
      .toHaveText("API est. $0.52")
      .click(rowCost(A))
      .pipe(opens)
      .expect(both(panel, attr("data-detail-id", A)))
      .toExist()
      .expect(summary)
      .toHaveText("API est. $0.42 · 3% of codex-pro weekly")
      .expect(both(summary, attr("aria-expanded", "true")))
      .toExist()
      .expect(sessions)
      .toHaveCount(2)
      .expect(inside(panel, data("cost-source")))
      .toHaveText(containing("anthropic.com/pricing"))
      .expect(inside(panel, data("cost-coverage")))
      .toHaveText("4 of 4 calls priced");
  }),
);

it.effect(
  "opening a task by its row leaves the cost block folded, and a click folds it again",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(readingOf(priced));
      s.pipe(pinned)
        .click(data("task-row", `${SPEC}:${A}`))
        .pipe(opens)
        .expect(both(summary, attr("aria-expanded", "false")))
        .toExist()
        .expect(sessions)
        .toHaveCount(0)
        .click(summary)
        .expect(sessions)
        .toHaveCount(2)
        .click(summary)
        .expect(sessions)
        .toHaveCount(0);
    }),
);

const costList = inside(card, data("card-cost-list", SPEC));
const costToggle = inside(costList, tag("button"));
const costLines = inside(card, data("card-cost-line"));

it.effect(
  "a card with a priced task and one with no usage is partial, and a repeat adds nothing",
  () =>
    Effect.gen(function* () {
      const repeated = tracedWith({
        [A]: [sessionOf("s_aaaaaa", 0.3), sessionOf("s_aaaaaa", 0.3), sessionOf("s_bbbbbb", 0.12)],
      });
      const once = tracedWith({ [A]: [sessionOf("s_aaaaaa", 0.3), sessionOf("s_bbbbbb", 0.12)] });
      yield* Effect.forEach([once, repeated], (trace) =>
        Effect.gen(function* () {
          const s = yield* viewerScene(readingOf(trace));
          s.pipe(pinned)
            .expect(cardTotal)
            .toHaveText("API est. $0.42 · partial · 1 of 2 tasks priced")
            .expect(rowCost(B))
            .toHaveText("Usage unavailable")
            .click(costToggle)
            .expect(costLines)
            .toHaveCount(2);
        }),
      );
    }),
);

it.effect("a card's disclosure lists its sessions and the allowance they took", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(readingOf(priced));
    s.pipe(pinned)
      .expect(costLines)
      .toHaveCount(0)
      .expect(both(costToggle, attr("aria-expanded", "false")))
      .toExist()
      .click(costToggle)
      .expect(both(costToggle, attr("aria-expanded", "true")))
      .toExist()
      .expect(inside(card, data("card-cost-line", `${A}:s_aaaaaa`)))
      .toHaveText(containing("t112 · attempt session s_aaaaaa"))
      .expect(inside(card, data("card-cost-line", `${B}:s_cccccc`)))
      .toHaveText(containing("API est. $0.10"))
      .expect(inside(card, data("card-allowance", "codex-pro")))
      .toHaveText(containing("3% of codex-pro weekly, resets 2026-12-05"));
  }),
);

it.effect("Tab reaches the estimate, and Enter on it opens the breakdown", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(readingOf(priced));
    s.pipe(pinned)
      // A native button is in the tab order unless told otherwise.
      .expect(both(both(rowCost(A), tag("button")), attr("tabindex")))
      .toHaveCount(0)
      .keydown(rowCost(A), "Enter")
      .pipe(opens)
      .expect(both(summary, attr("aria-expanded", "true")))
      .toExist()
      .expect(sessions)
      .toHaveCount(2);
  }),
);

it.effect("a row keeps its title beside the estimate, which is its own button", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(readingOf(priced));
    const cell = inside(card, data("row-cell"));
    s.pipe(pinned)
      .expect(cell)
      .toHaveCount(2)
      .expect(inside(cell, data("task-row", `${SPEC}:${A}`)))
      .toHaveText(containing(A))
      .expect(inside(cell, rowCost(A)))
      .toHaveText("API est. $0.42");
  }),
);

const css = pipe(
  readFileSync(new URL("../src/ui/components.css", import.meta.url), "utf8"),
  String.replaceAll(/\/\*[\s\S]*?\*\//gu, ""),
);

it("a row's cell is a size container, and below 380px the estimate takes its own line", () => {
  assert(css).toMatch(/\.row-cell \{[^}]*container-type: inline-size/u);
  assert(css).toMatch(
    /@container \(max-width: 380px\) \{[^@]*\.row-pair > \.row \{[^}]*flex-basis: 100%/u,
  );
});
