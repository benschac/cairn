import type { PrdSectionId, Trace } from "@prddd/contract";
import { Mount as UiMount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, Effect, Option, Predicate, Stream, Number } from "effect";

import { styleText } from "../effect-ui/attributes.ts";
import { memoView } from "../effect-ui/memo.ts";
import { Message } from "../message.ts";
import { statusWordOf } from "../reader.ts";
import { outlineOf, type OutlineEntry } from "../reading.ts";
import { dotView, labelView } from "../ui/marks.ts";

/** The outline's entry for a section, as the focus command and the mount find it. */
export const outlineEntrySelector = (id: PrdSectionId): string => `[data-outline-entry="${id}"]`;

const CURRENT = '[data-outline-entry][aria-current="location"]';

/**
 * Scrolls the outline so its current entry shows, when it is above or below what the outline shows.
 * It moves the outline alone, never the page or the panes around it.
 */
const revealCurrent = (outline: HTMLElement) =>
  Option.match(Option.fromNullOr(outline.querySelector(CURRENT)), {
    onNone: () => undefined,
    onSome: (entry) => {
      const box = outline.getBoundingClientRect();
      const at = entry.getBoundingClientRect();
      // Above the top: scroll up by the gap. Below the bottom: down by it. Inside: stay.
      const above = Number.min(0, at.top - box.top - 12);
      const below = Number.max(0, at.bottom - box.bottom + 12);
      outline.scrollTop += above < 0 ? above : below;
      // A narrow window lays the outline out as a strip: the same, sideways.
      const before = Number.min(0, at.left - box.left - 12);
      const after = Number.max(0, at.right - box.right + 12);
      outline.scrollLeft += before < 0 ? before : after;
    },
  });

/**
 * Keeps the outline's current entry in view: when it mounts and each time the current entry
 * changes, as the PRD scrolls. The observer goes with the outline. It sends no Message.
 */
export const KeepOutlineCurrent = UiMount.makeStream(
  "KeepOutlineCurrent",
  { args: {} },
  (element: HTMLElement) =>
    Stream.callback<Message>(() =>
      Effect.gen(function* () {
        yield* Effect.sync(() => revealCurrent(element));
        // Environments without MutationObserver look once.
        if (Predicate.hasProperty(globalThis, "MutationObserver")) {
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const observer = new MutationObserver(() => revealCurrent(element));
              observer.observe(element, {
                attributeFilter: ["aria-current"],
                attributes: true,
                childList: true,
                subtree: true,
              });
              return observer;
            }),
            (observer) => Effect.sync(() => observer.disconnect()),
          );
        }
      }),
    ),
);

/** `5/12`, with a meter, or the status in words for a section with no tasks. */
const entryMetaView = (h: Html.H<Message>, entry: OutlineEntry) =>
  h.span.class("outline-meta").children(
    Option.getOrUndefined(Option.map(entry.maybeStatus, (status) => dotView(h, status))),
    entry.counts.tasks === 0
      ? h.span.children(
          Option.getOrElse(Option.map(entry.maybeStatus, statusWordOf), () => "no tasks"),
        )
      : [
          h.span
            .attr("data-outline-count", "")
            .children(`${entry.counts.done}/${entry.counts.tasks}`),
          h.span
            .class("outline-meter")
            .attr("aria-hidden", "true")
            .children(
              h.span.attr(
                "style",
                styleText({ width: `${(entry.counts.done * 100) / entry.counts.tasks}%` }),
              ),
            ),
        ],
  );

const entryView = (h: Html.H<Message>, entry: OutlineEntry) =>
  // Keyed, so the entry that holds focus keeps it when entries open above it.
  h.li.key(`${entry.id}:${entry.line}`).children(
    h.button
      .attr("type", "button")
      .class("outline-entry")
      .attr("data-outline-entry", entry.id)
      .attr("data-depth", `${entry.level}`)
      .attr("data-trail", entry.isOnTrail ? "" : undefined)
      .attr("aria-current", entry.isCurrent ? "location" : undefined)
      .attr(
        "title",
        entry.counts.tasks === 0
          ? entry.title
          : `${entry.title}: ${entry.counts.done} of ${entry.counts.tasks} tasks done`,
      )
      .on("click", Message.ClickedOutlineSection({ id: entry.id }))
      .on(
        "keydown",
        ({ key }) =>
          key === "ArrowDown" || key === "ArrowUp"
            ? Message.PressedOutlineArrow({ id: entry.id, isDown: key === "ArrowDown" })
            : undefined,
        { preventDefault: true },
      )
      .children(h.span.class("outline-title").children(entry.title), entryMetaView(h, entry)),
  );

/** The outline's list, built again only when the trace, the current section or the query changes. */
const outlineListView = (
  h: Html.H<Message>,
  trace: Trace,
  current: PrdSectionId | undefined,
  query: string,
) =>
  Array.match(outlineOf(trace, Option.fromUndefinedOr(current), query), {
    onEmpty: () =>
      h.p.class("outline-empty").attr("role", "status").children("No section matches."),
    onNonEmpty: (entries) =>
      h.ol.class("outline-list").children(Array.map(entries, (entry) => entryView(h, entry))),
  });

/**
 * The outline beside the document: a find field and the PRD's sections, each with how many of its
 * tasks are done. The current section's entry is marked as the location, and clicking an entry
 * brings its section to the top of the document. It scrolls on its own.
 */
export const outlineView = (
  h: Html.H<Message>,
  trace: Trace,
  maybeCurrent: Option.Option<PrdSectionId>,
  query: string,
) =>
  h.nav
    .class("outline")
    .attr("aria-label", "Document outline")
    .attr("data-outline", "")
    .onMount(KeepOutlineCurrent())
    .children(
      labelView(h, "Document"),
      h.input
        .class("outline-find")
        .attr("type", "search")
        .attr("aria-label", "Find a section or task")
        .attr("placeholder", "Find a section or task")
        .attr("autocomplete", "off")
        .value(query)
        .on("input", ({ value }) => Message.ChangedOutlineQuery({ query: value })),
      memoView(h, outlineListView, trace, Option.getOrUndefined(maybeCurrent), query),
    );
