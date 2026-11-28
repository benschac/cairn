import { Array, Option, Result } from "effect";

import { Clipboard } from "./clipboard.ts";
import { LinkNavigation, PresenceConnection, Screen, TraceData } from "./model.ts";
import { noticeOf } from "./links.ts";
import { currentSource } from "./load.ts";
import { loadsOnce } from "./source.ts";
import { INITIAL_WIDTHS, Resize } from "./panes.ts";
import { linkRoute } from "./route.ts";
import { NO_SEARCH } from "./search.ts";
import { LoadTrace, type Return } from "./update.ts";
import type { Url } from "./url.ts";

/**
 * The viewer as it starts at an address. A link in the address waits for the first trace, which
 * opens it; a path that is not a link opens nothing, under the notice that says why. With no address, as in a test, it starts at `/`.
 */
export const init = (url?: Url): Return => {
  const opened = Option.match(Option.fromUndefinedOr(url), {
    onNone: () => Result.succeed([]),
    onSome: linkRoute.parse,
  });
  return {
    // The demo and the hosted service load once. Under cairn serve the first poll is the first load,
    // so the bundled trace can never arrive after, and replace, a live one.
    commands: loadsOnce(currentSource()) ? [LoadTrace.make()] : [],
    model: {
      diffStyle: "unified",
      detail: [],
      isShowingModels: true,
      clipboard: Clipboard.Idle({ request: 0 }),
      maybeLinkNotice: Result.match(opened, {
        onFailure: (error) => noticeOf(Result.fail(error)),
        onSuccess: () => Option.none(),
      }),
      maybeSelectedPassage: Option.none(),
      navigation: Option.match(
        Option.filter(Result.getSuccess(opened), Array.isReadonlyArrayNonEmpty),
        {
          onNone: () => LinkNavigation.Idle(),
          onSome: (link) => LinkNavigation.AwaitingTrace({ link }),
        },
      ),
      maybeHovered: Option.none(),
      maybeMeasuredWires: Option.none(),
      patches: {},
      sessions: {},
      openedTurns: {},
      fullTurns: {},
      maybeHighlightedTurn: Option.none(),
      presenceConnection: PresenceConnection.Connecting(),
      reader: {
        density: "summary",
        isLinksTransitive: false,
        isPrdCondensed: false,
        maybeAtTop: Option.none(),
        maybeFocus: Option.none(),
        maybeLinksOpen: Option.none(),
        maybeMarked: Option.none(),
        maybePassage: Option.none(),
        maybePinned: Option.none(),
        opened: {},
        prdOpened: {},
        unfolded: {},
      },
      resize: Resize.Idle(),
      search: NO_SEARCH,
      screen: Screen.Reader(),
      trace: TraceData.Loading(),
      widths: INITIAL_WIDTHS,
      stacksSizing: "followChart",
    },
  };
};
