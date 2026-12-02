import { Array, Match, Option, Result } from "effect";

import { Clipboard } from "./clipboard.ts";
import { NO_DOCUMENTS } from "./hosted/directory.ts";
import { NO_EDITOR } from "./hosted/editorModel.ts";
import { NO_HISTORY } from "./hosted/historyModel.ts";
import { NO_LIVE } from "./hosted/liveModel.ts";
import { Account, type HostedModel } from "./hosted/model.ts";
import { NO_DISCUSSION } from "./hosted/discussion.ts";
import { NO_DOC_LINKS } from "./hosted/docLinks.ts";
import { NO_PLAN_SOURCE } from "./hosted/plan.ts";
import { HostedRoute, callbackErrorOf, routeOfUrl } from "./hosted/route.ts";
import { NO_BILLING } from "./hosted/billing.ts";
import { NO_SETTINGS } from "./hosted/settings.ts";
import { NO_SHARING } from "./hosted/sharing.ts";
import { LoadMe } from "./hosted/update.ts";
import { noticeOf } from "./links.ts";
import { currentSource } from "./load.ts";
import { hasPresence } from "./source.ts";
import { LinkNavigation, PresenceConnection, Screen, TraceData } from "./model.ts";
import { INITIAL_WIDTHS, Resize } from "./panes.ts";
import { linkRoute } from "./route.ts";
import { NO_SEARCH } from "./search.ts";
import { LoadTrace, type Return } from "./update.ts";
import { type Url } from "./url.ts";

/** The hosted build at an address: nobody known yet, on the screen the address names. */
export const hostedAt = (url?: Url): HostedModel => ({
  account: Account.Checking(),
  discussion: NO_DISCUSSION,
  docLinks: NO_DOC_LINKS,
  documents: NO_DOCUMENTS,
  editor: NO_EDITOR,
  history: NO_HISTORY,
  live: NO_LIVE,
  maybeCallbackError: Option.flatMap(Option.fromUndefinedOr(url), callbackErrorOf),
  maybeLast: Option.none(),
  maybeRoute: Option.match(Option.fromUndefinedOr(url), {
    onNone: () => Option.some(HostedRoute.Home()),
    onSome: routeOfUrl,
  }),
  planSource: NO_PLAN_SOURCE,
  billing: NO_BILLING,
  settings: NO_SETTINGS,
  sharing: NO_SHARING,
});

/**
 * The viewer as it starts at an address. A link in the address waits for the first trace, which
 * opens it; a path that is not a link opens nothing, under the notice that says why. With no address, as in a test, it starts at `/`.
 * The hosted build has no trace to open a link in: it asks who is signed in, and its address is a
 * route (`hosted/route.ts`).
 */
export const init = (url?: Url): Return => {
  const source = currentSource();
  const isHosted = source.kind === "hosted";
  const opened = Option.match(Option.fromUndefinedOr(url), {
    onNone: () => Result.succeed([]),
    onSome: (address) => (isHosted ? Result.succeed([]) : linkRoute.parse(address)),
  });
  return {
    // The demo loads its trace once, and the hosted service asks who is signed in once. Under prd
    // serve the first poll is the first load, so the bundled trace can never arrive after, and
    // replace, a live one.
    commands: Match.value(source.kind).pipe(
      Match.when("demo", () => [LoadTrace.make()]),
      Match.when("hosted", () => [LoadMe.make()]),
      Match.when("local", () => []),
      Match.exhaustive,
    ),
    model: {
      diffStyle: "unified",
      detail: [],
      isCostOpen: false,
      isShowingModels: true,
      isShowingResolvedNotes: false,
      openedNotes: {},
      clipboard: Clipboard.Idle({ request: 0 }),
      maybeMenu: Option.none(),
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
      maybeHosted: isHosted ? Option.some(hostedAt(url)) : Option.none(),
      maybeMeasuredWires: Option.none(),
      patches: {},
      sessions: {},
      openedTurns: {},
      fullTurns: {},
      maybeHighlightedTurn: Option.none(),
      maybeTurnScroll: Option.none(),
      turnScrollRequest: 0,
      presenceConnection: hasPresence(source)
        ? PresenceConnection.Connecting()
        : PresenceConnection.Absent(),
      reader: {
        chainOpened: {},
        costOpened: {},
        density: "summary",
        isLinksTransitive: false,
        isPrdCondensed: false,
        ledgerFilter: "all",
        maybeAtTop: Option.none(),
        maybeLedgerRow: Option.none(),
        outlineQuery: "",
        maybeChained: Option.none(),
        maybeFocus: Option.none(),
        maybeLinkedStatement: Option.none(),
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
      layout: "reader",
      trace: TraceData.Loading(),
      widths: INITIAL_WIDTHS,
      stacksSizing: "followChart",
    },
  };
};
