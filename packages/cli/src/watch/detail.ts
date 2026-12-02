import { encodeLink, isStatusEvent } from "@prddd/contract";
import type { Attempt, TaskId, TaskStatus, TraceTask } from "@prddd/contract";
import { ranOf } from "@prddd/core/ran";
import { Array, DateTime, Match, Number, Option, Result, String } from "effect";

import { DEFAULT_BASE } from "../commands/link.ts";
import type { Symbols } from "./symbols.ts";

/** How a piece of text is drawn: a status draws as its colour, beside its symbol. */
export type Tone = "plain" | "bold" | "dim" | TaskStatus;

export interface Piece {
  readonly text: string;
  readonly tone: Tone;
}

/** One line of the right pane: pieces drawn one after another. */
export type DetailLine = ReadonlyArray<Piece>;

/** The viewer's link to a task, as `prd link <task>` prints it. */
export const viewerUrlOf = (id: TaskId): string =>
  Result.match(encodeLink([{ id, kind: "task" }]), {
    onFailure: () => DEFAULT_BASE,
    onSuccess: (path) => `${DEFAULT_BASE}${path}`,
  });

/** A line of the timeline with the time it is sorted by. */
interface TimedLine {
  readonly line: DetailLine;
  readonly ts: DateTime.Utc;
}

const line = (text: string, tone: Tone = "plain"): DetailLine => [{ text, tone }];
const labelled = (label: string, text: string): DetailLine => [
  { text: String.padEnd(10)(label), tone: "dim" },
  { text, tone: "plain" },
];
const heading = (text: string): DetailLine => line(text, "bold");
const blank: DetailLine = line("");

/** Reported cost is a charge; priced cost is a catalog estimate, and says so. */
const costOf = (attempt: Attempt) => {
  const usd = Option.match(Option.fromNullOr(attempt.cost), {
    onNone: () => "?",
    onSome: (cost) => cost.toFixed(2),
  });
  return Match.value(attempt.costSource).pipe(
    Match.when("unknown", () => "cost unknown"),
    Match.when("priced", () => `~${usd} estimated`),
    Match.when("reported", () => `${usd} reported`),
    Match.exhaustive,
  );
};

/** What a task ran on; a task with events but no recorded pair did run, we only do not know on what. */
const ranText = (task: TraceTask, ran: ReturnType<typeof ranOf>) =>
  Match.value(ran.ran).pipe(
    Match.when(true, () => `${ran.model} (${ran.reasoning})`),
    Match.orElse(() => (Array.isReadonlyArrayEmpty(task.events) ? "not started" : "not recorded")),
  );

const tokensOf = (count: number | null) =>
  Option.match(Option.fromNullOr(count), {
    onNone: () => "?",
    onSome: (found) => (found >= 1000 ? `${Number.round(found / 1000, 1)}k` : `${found}`),
  });

/** The event's time to the minute, as `2026-12-02 10:15`. */
const stampOf = (ts: DateTime.Utc) =>
  String.replace("T", " ")(String.slice(0, 16)(DateTime.formatIso(ts)));

/** The task's status events and its review and conflict usage, in the order they happened. */
const timelineOf = (task: TraceTask, symbols: Symbols): ReadonlyArray<DetailLine> => {
  const entries: ReadonlyArray<TimedLine> = Array.appendAll(
    Array.map(Array.filter(task.events, isStatusEvent), (event): TimedLine => {
      const found = symbols.status[event.status];
      return {
        line: [
          { text: `  ${stampOf(event.ts)} `, tone: "dim" },
          { text: found.symbol, tone: event.status },
          { text: ` ${found.word}`, tone: "plain" },
          {
            text: Option.match(Option.fromUndefinedOr(event.detail), {
              onNone: () => "",
              onSome: (detail) => `  ${detail}`,
            }),
            tone: "dim",
          },
        ],
        ts: event.ts,
      };
    }),
    Array.map(task.usageEvents, (event): TimedLine => ({
      line: [
        { text: `  ${stampOf(event.ts)} `, tone: "dim" },
        {
          text: `${event.purpose} usage: ${event.model} (${event.reasoning})`,
          tone: "plain",
        },
      ],
      ts: event.ts,
    })),
  );
  return Array.map(
    Array.sortWith(entries, (entry) => entry.ts, DateTime.Order),
    (entry) => entry.line,
  );
};

/**
 * What the right pane says about one task: its sections, branch and worktree, what it ran on beside
 * what the plan chose, its attempts with their usage and cost, its events in order, its gate
 * reasons, its commits with their sessions and its viewer link.
 */
export const detailLinesOf = (task: TraceTask, symbols: Symbols): ReadonlyArray<DetailLine> => {
  const ran = ranOf(task);
  const status = symbols.status[task.status];
  return Array.flatten([
    [
      [
        { text: task.id, tone: "bold" },
        { text: `  ${task.title}`, tone: "plain" },
      ],
      [
        { text: status.symbol, tone: task.status },
        { text: ` ${status.word}`, tone: "plain" },
      ],
      blank,
      heading("PRD sections"),
    ] satisfies ReadonlyArray<DetailLine>,
    Array.map(task.prdSections, (id) => line(`  ${id}`)),
    [heading("Spec sections")],
    Array.map(task.specSections, (id) => line(`  ${id}`)),
    [
      blank,
      labelled("Branch", task.branch),
      labelled(
        "Worktree",
        Option.getOrElse(Option.fromNullOr(task.worktree), () => "none"),
      ),
      labelled("Planned", `${task.model} (${task.reasoning})`),
      labelled("Ran on", ranText(task, ran)),
      labelled(
        "Waits on",
        Array.match(task.waitsOn, {
          onEmpty: () => "nothing",
          onNonEmpty: Array.join(", "),
        }),
      ),
      blank,
      heading(`Attempts (${Array.length(task.attempts)})`),
    ] satisfies ReadonlyArray<DetailLine>,
    Array.flatMap(task.attempts, (attempt): ReadonlyArray<DetailLine> => [
      line(
        `  #${attempt.n} ${attempt.kind} ${attempt.model} (${attempt.reasoning}) ${attempt.outcome}`,
      ),
      line(
        `      ${costOf(attempt)}  in ${tokensOf(attempt.usage.input)} out ${tokensOf(attempt.usage.output)}`,
        "dim",
      ),
    ]),
    [blank, heading(`Events (${Array.length(task.events) + Array.length(task.usageEvents)})`)],
    timelineOf(task, symbols),
    [
      blank,
      heading("Gate"),
      line(task.gate.required ? `  ${symbols.gate} needs a human before it lands` : "  none"),
    ],
    Array.map(task.gate.reasons, (reason) => line(`  ${reason}`)),
    [blank, heading(`Commits (${Array.length(task.commits)})`)],
    Array.map(task.commits, (commit) =>
      line(
        `  ${String.slice(0, 7)(commit.sha)} ${Option.getOrElse(
          Option.fromNullOr(commit.session),
          () => "no session",
        )}  ${commit.subject}`,
      ),
    ),
    [blank, labelled("Link", viewerUrlOf(task.id))],
  ]);
};
