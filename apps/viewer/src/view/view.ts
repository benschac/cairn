import type { Participant, Trace } from "@prddd/contract";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, Option } from "effect";

import { styleText } from "../effect-ui/attributes.ts";
import { copyLinksOf } from "../links.ts";
import { Message } from "../message.ts";
import { PresenceConnection, Screen, TraceData, loadedTraceOf, type Model } from "../model.ts";
import { notesFor } from "../notes.ts";
import { labelOf } from "../readers.ts";
import { hostedView } from "../hosted/view/shellView.ts";
import { codeView, type CodeMessages } from "./codeView.ts";
import { menuView } from "./menuView.ts";
import { readerView } from "./readerView.ts";

const joinedText = (others: ReadonlyArray<Participant>) =>
  Array.match(others, {
    onEmpty: () => "Nobody else is here.",
    onNonEmpty: (present) => `Here now: ${Array.join(Array.map(present, labelOf), ", ")}`,
  });

const presenceText = (model: Model) =>
  PresenceConnection.match(model.presenceConnection, {
    Absent: () => "",
    Joined: ({ room }) =>
      joinedText(Array.filter(room.participants, (person) => person.id !== room.you)),
    AwaitingRoom: () => joinedText([]),
    Connecting: () => joinedText([]),
    Disconnected: () => "The presence connection is lost. Other participants are not shown.",
  });

const codeMessages: CodeMessages = {
  onBack: Message.ClickedBackToPlan(),
  onDismissNotice: Message.ClickedDismissLinkNotice(),
  onDiffStyle: (style) => Message.ClickedDiffStyle({ style }),
  onClickCommit: (sha) => Message.ClickedTreeCommit({ sha }),
  onClickFile: (path) => Message.ClickedTreeFile({ path }),
  onClickTask: (id) => Message.ClickedTreeTask({ id }),
  onTurn: (id) => Message.ClickedTurn({ id }),
  onMoreOfTurn: (id) => Message.ClickedMoreOfTurn({ id }),
};

const loadingView = (h: Html.H<Message>) =>
  h.p.attr("role", "status").attr("data-loading", "").children("Loading the trace...");

const alertView = (h: Html.H<Message>, error: string) => h.p.attr("role", "alert").children(error);

/**
 * The viewer's whole view: the reader or the code view, in `main`.
 */
export const view = (h: Html.H<Message>, model: Model) =>
  Option.match(model.maybeHosted, {
    onNone: () => withMenuView(h, model, viewerView(h, model)),
    onSome: (hosted) => hostedView(h, model, hosted),
  });

/** The screen, and over it the command menu while it is open. */
const withMenuView = (h: Html.H<Message>, model: Model, screen: View.Content<Message>) =>
  h.div.attr("style", styleText({ display: "contents" })).children(
    screen,
    Array.map(Array.fromOption(model.maybeMenu), (menu) => menuView(h, model, menu)),
  );

const viewerView = (h: Html.H<Message>, model: Model) =>
  Screen.match(model.screen, {
    Reader: () => readerScreenView(h, model),
    Code: (code) =>
      h.main(
        Option.match(loadedTraceOf(model.trace), {
          onNone: () => loadingView(h),
          onSome: (trace) =>
            codeView(
              h,
              trace,
              code,
              model.patches,
              model.diffStyle,
              model,
              model.maybeLinkNotice,
              copyLinksOf(model),
              codeMessages,
              notesFor(trace, model),
              model.isShowingResolvedNotes,
            ),
        }),
      ),
  });

/**
 * The reader fills the window: main is a column of the reader and, when the trace is stale, the
 * alert above it, so the window never scrolls and each pane keeps its own scroll.
 */
const readerScreenView = (h: Html.H<Message>, model: Model) => {
  const presence = presenceText(model);
  const loaded = (trace: Trace) => readerView(h, trace, model, presence);
  return h.main
    .attr(
      "style",
      styleText({
        display: "flex",
        "flex-direction": "column",
        height: "100vh",
        overflow: "hidden",
      }),
    )
    .children(
      TraceData.match(model.trace, {
        Failure: ({ error }) => alertView(h, error),
        Loading: () => loadingView(h),
        Stale: ({ data, error }) => [alertView(h, error), loaded(data)],
        Success: ({ data }) => loaded(data),
      }),
    );
};
