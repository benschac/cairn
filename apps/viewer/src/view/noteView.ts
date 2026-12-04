import type { Html } from "@effect/ui/html";
import { decodeLink, type Note } from "@prddd/contract";
import { Array, Option, Record, Result } from "effect";

import { switchView } from "../effect-ui/controls.ts";
import { renderMarkdown } from "../markdown.ts";
import { pathOfLink } from "../links.ts";
import { Message } from "../message.ts";
import { labelText } from "../noteText.ts";
import { Spot, openCountOf, type Notes, type Placed } from "../notes.ts";

/** The main mouse button. */
const PRIMARY_BUTTON = 0;

/** The mark in front of a count of notes, on a row, a chip and a marker. */
const NOTE_MARK = "◆";

/** `1 open note`, `2 open notes`. */
const openText = (count: number): string => `${count} open note${count === 1 ? "" : "s"}`;

/**
 * "Show resolved notes": lists resolved notes too. It is only in a bar whose trace has notes. The
 * switch is this window's own, so it changes no note and nobody else's view.
 */
export const resolvedNotesSwitchView = (h: Html.H<Message>, isChecked: boolean) =>
  switchView(h, {
    id: "resolved-notes-switch",
    isChecked,
    label: "Show resolved notes",
    onToggle: () => Message.ClickedResolvedNotesSwitch(),
  });

/**
 * A note's kind and, beside it, its label when it has one; then who wrote it and whether it is
 * open. A note without a label shows none.
 */
const noteHeadView = (h: Html.H<Message>, { note }: Placed) =>
  h.header
    .class("note-head")
    .children(
      h.strong(note.kind),
      Option.getOrUndefined(
        Option.map(Option.fromNullOr(note.label), ({ label }) =>
          h.span.class("chip").attr("data-note-label", label).children(labelText(label)),
        ),
      ),
      h.span.attr("data-note-author", "").children(` by ${note.author}`),
      h.span.attr("data-note-status", "").children(` · ${note.status}`),
    );

/**
 * What the note says about where it is: the messages of the steps that did not resolve, or, for a
 * note on a passage, the passage itself.
 */
const noteWhereView = (h: Html.H<Message>, { spot }: Placed) =>
  Spot.$match(spot, {
    Line: () => undefined,
    Missing: ({ messages }) =>
      h.p.class("note-missing").attr("data-note-missing", "").children(Array.join(messages, " ")),
    Section: () => undefined,
    Task: () => undefined,
  });

/**
 * The link that opens the note's anchor, an anchor element so it can be copied or opened in a new
 * window. It is only there when the anchor decodes: an address that is no link has no destination
 * to follow, and the note lists what is wrong with it instead.
 */
const noteLinkView = (h: Html.H<Message>, note: Note) =>
  Result.match(decodeLink(note.anchor), {
    onFailure: () => undefined,
    onSuccess: (link) =>
      h.a
        .class("lnk")
        .attr("href", pathOfLink(link))
        .attr("data-note-link", note.id)
        // A click with another button or a modifier key is left to the browser, which opens the
        // anchor in a new tab or window.
        .on(
          "click",
          ({ alt, button, ctrl, meta, shift }) =>
            button === PRIMARY_BUTTON && !alt && !ctrl && !meta && !shift
              ? Message.ClickedNoteLink({ path: note.anchor })
              : undefined,
          { preventDefault: true },
        )
        .children("Open"),
  });

/**
 * One note: its kind, label, author and status, its markdown body, and a link that opens its
 * anchor. The link is an anchor, so it can be copied or opened in a new window, and a plain click
 * opens it in this one. The body's headings carry no section IDs, which the panes look up by.
 */
export const noteItemView = (h: Html.H<Message>, placed: Placed) =>
  h.article
    .key(placed.note.id)
    .class("note")
    .attr("data-note", placed.note.id)
    .attr("data-note-kind", placed.note.kind)
    .attr("data-note-state", placed.note.status)
    .children(
      noteHeadView(h, placed),
      h.div
        .class("note-body")
        .attr("data-note-body", "")
        .children(
          renderMarkdown(placed.note.body, h, {
            attributesOf: () => ({ "data-section": undefined, id: undefined }),
            headingOffset: 3,
          }),
        ),
      noteWhereView(h, placed),
      noteLinkView(h, placed.note),
    );

/** The notes as a list, each opening its link: the task detail's part. */
export const notesListView = (h: Html.H<Message>, notes: Notes) =>
  h.div
    .class("note-list")
    .attr("data-note-list", "")
    .children(Array.map(notes, (placed) => noteItemView(h, placed)));

/**
 * A small button with the count of open notes, for a heading or a card's header. None when the
 * section has no note to show.
 */
export const noteMarkerView = (
  h: Html.H<Message>,
  id: string,
  notes: Notes,
  opened: Record.ReadonlyRecord<string, boolean>,
) =>
  Array.isReadonlyArrayNonEmpty(notes)
    ? h.button
        .attr("type", "button")
        .class("btn note-marker")
        .attr("data-note-marker", id)
        .attr("aria-expanded", `${Option.getOrElse(Record.get(opened, id), () => false)}`)
        .attr("aria-label", openText(openCountOf(notes)))
        .on("click", Message.ClickedNoteMarker({ id }))
        .children(`${NOTE_MARK} ${openCountOf(notes)}`)
    : null;

/** The notes of an opened marker, under the heading or the card's header it sits beside. */
export const notePanelView = (
  h: Html.H<Message>,
  id: string,
  notes: Notes,
  opened: Record.ReadonlyRecord<string, boolean>,
) =>
  Array.isReadonlyArrayNonEmpty(notes) && Option.getOrElse(Record.get(opened, id), () => false)
    ? h.div.class("note-panel").attr("data-note-panel", id).children(notesListView(h, notes))
    : null;

/** `◆ 2`: the open notes a task has, on its row and its chip. Nothing when none is open. */
export const noteCountView = (h: Html.H<Message>, id: string, notes: Notes) => {
  const count = openCountOf(notes);
  return count === 0
    ? undefined
    : h.span
        .class("note-count")
        .attr("data-note-count", id)
        .attr("title", openText(count))
        .attr("aria-label", openText(count))
        .children(`${NOTE_MARK} ${count}`);
};
