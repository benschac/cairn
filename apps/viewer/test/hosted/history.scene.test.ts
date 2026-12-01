import { Revision, RevisionBody } from "@prddd/contract/hosted";
import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Option, Result, Schema, String, Struct } from "effect";
import { expect } from "vitest";

import { Viewer } from "../../src/app.ts";
import { SaveFailure } from "../../src/hosted/editorModel.ts";
import {
  LoadHistory,
  ReadRevision,
  ReloadRevisions,
  RestoreRevision,
  historyMessage,
} from "../../src/hosted/history.ts";
import { HistoryMessage, type Loaded } from "../../src/hosted/historyModel.ts";
import { prdTraceOf } from "../../src/hosted/prdTrace.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { init } from "../../src/init.ts";
import { PushUrl } from "../../src/route.ts";
import { update } from "../../src/update.ts";
import { UrlRequest } from "../../src/url.ts";
import { byRole, data, prdScrolledTo, sent, type ViewerSteps } from "../fixtures.ts";
import { PERSONAL, documentOf, inHostedBuild, meOf, signedIn, viewOf } from "./support.ts";

// A PRD's revision history: the list, one earlier revision read under a banner, and restore.

const completed = Message.CompletedNavigation();

const DOC = documentOf("doc_cccccccccccc", "Roadmap");
const HISTORY_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc/history`;
const READER_PATH = `/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`;
const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version.\n";

const LETTERS = Array.fromIterable("abcdefghijklmnop");

/** The letter that names revision `number` in the fixtures' IDs. */
const letterOf = (number: number) => Option.getOrElse(Array.get(LETTERS, number - 1), () => "z");

const revisionId = (letter: string) => `rev_${String.repeat(12)(letter)}`;

const AUTHORS = {
  ada: { name: "Ada", principal: { kind: "user", userId: "u_ada" } },
  grace: { name: "Grace", principal: { kind: "user", userId: "u_grace" } },
};

interface Made {
  readonly at?: string;
  readonly author?: keyof typeof AUTHORS;
  readonly kind?: "prd" | "spec";
  readonly markdown?: string;
  readonly restoredFrom?: string | null;
}

const encodedRevision = (letter: string, number: number, made: Made = {}) => ({
  at: Option.getOrElse(Option.fromUndefinedOr(made.at), () => "2026-11-03T09:05:00.000Z"),
  author: AUTHORS[Option.getOrElse(Option.fromUndefinedOr(made.author), () => "grace" as const)],
  bytes: 10,
  documentId: DOC.id,
  hash: String.repeat(64)("a"),
  id: revisionId(letter),
  kind: Option.getOrElse(Option.fromUndefinedOr(made.kind), () => "prd" as const),
  number,
  parent: number === 1 ? null : revisionId(letterOf(number - 1)),
  restoredFrom: Option.getOrElse(Option.fromUndefinedOr(made.restoredFrom), () => null),
});

/** A revision as the list sends it, without its text. */
const listed = (letter: string, number: number, made: Made = {}) =>
  Schema.decodeUnknownSync(Revision)(encodedRevision(letter, number, made));

/** A revision as `GET .../revisions/:rev` and a restore send it. */
const bodyOf = (letter: string, number: number, made: Made = {}) =>
  Schema.decodeUnknownSync(RevisionBody)(
    Struct.assign(encodedRevision(letter, number, made), {
      markdown: Option.getOrElse(Option.fromUndefinedOr(made.markdown), () => MARKDOWN),
    }),
  );

const FIRST_TEXT = "# Roadmap\n\n## Goal\n\nShip it as it was.\n";

/** Three saves, newest first: Grace on 3 Nov, Ada on 4 Nov, Grace on 5 Nov. */
const THREE = [
  listed("c", 3, { at: "2026-11-05T11:30:00.000Z" }),
  listed("b", 2, { at: "2026-11-04T10:00:00.000Z", author: "ada" }),
  listed("a", 1),
];

const loadedOf = (
  revisions: ReadonlyArray<Revision> = THREE,
  maybeBody: Option.Option<RevisionBody> = Option.none(),
  access = "edit",
): Loaded => ({ maybeBody, revisions, view: viewOf(DOC, MARKDOWN, access) });

const settledLoad = (
  loaded: Result.Result<Loaded, string>,
  maybeRevision: Option.Option<string> = Option.none(),
) =>
  historyMessage(HistoryMessage.SettledLoad({ document: DOC.id, maybeRevision, result: loaded }));

const settledRestore = (revision: string, result: Result.Result<RevisionBody, SaveFailure>) =>
  historyMessage(HistoryMessage.SettledRestore({ document: DOC.id, result, revision }));

const remembered = (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id: PERSONAL.id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

/** Ada opens the history at its own address, and it loads as `loaded`. */
const historyAt = (
  path: string,
  loaded: Result.Result<Loaded, string>,
  maybeRevision = Option.none<string>(),
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: Option.some({ hash: "", pathname: path, search: "" }),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
    remembered(s);
    s.expect(data("loading")).toHaveText("Loading the history...");
    s.resolve(
      LoadHistory.make({ document: DOC.id, maybeRevision }),
      settledLoad(loaded, maybeRevision),
    );
    return s;
  });

/** How many Commands named `name` wait for an answer. */
const waiting = (s: ViewerSteps, name: string) =>
  Array.length(Array.filter(s.pending, ({ command }) => command.name === name));

/** The reader on a revision's text mounts, and finds the first heading at its top. */
const readerMounted = (markdown: string) =>
  prdScrolledTo(Option.getOrThrow(Array.head(prdTraceOf("Roadmap", markdown).prd.sections)).id);

const ROWS = data("revision");
const QUESTION = data("restore-question");
const restoreOf = (number: number) => byRole("button", { name: `Restore revision ${number}` });

const counted = Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 1 }));

// THE LIST

it.effect("the history lists each revision with its number, author and time, newest first", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.expect(data("screen", "history")).toExist();
      s.expect(byRole("heading", { name: "History of Roadmap" })).toExist();
      s.expect(byRole("link", { name: "Revision 3" })).toHaveAttribute(
        "href",
        `${HISTORY_PATH}/${revisionId("c")}`,
      );
      s.expect(data("revision", revisionId("a"))).toExist();
      s.expect(data("revision", revisionId("a"))).toHaveText(
        "Revision 1 by Grace, 3 Nov 2026, 09:05Restore",
      );
      s.expect(byRole("link", { name: "Back to the PRD" })).toHaveAttribute("href", READER_PATH);
      s.expect(restoreOf(1)).toExist();
    }),
  ),
);

it.effect.prop(
  "the list holds every revision the server sent, newest first, and says where a restored one came from",
  [counted],
  ([count]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const revisions = Array.makeBy(count, (index) => {
          const number = count - index;
          const letter = letterOf(number);
          return number === 1
            ? listed(letter, number)
            : listed(letter, number, { restoredFrom: number === count ? revisionId("a") : null });
        });
        const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf(revisions)));
        // Every revision is in the list; only the rows near the visible part are in the page.
        s.expect(data("revision", revisionId(letterOf(count)))).toHaveAttribute(
          "aria-setsize",
          `${count}`,
        );
        // Newest first.
        s.expect(data("revisions", "prd")).toHaveText(new RegExp(`^Revision ${count} `, "u"));
        if (count > 1) {
          s.expect(data("restored-from")).toHaveText(", restored from 1");
        } else {
          s.expect(data("restored-from")).toBeAbsent();
        }
        s.expect(byRole("link", { name: `Revision ${count + 1}` })).toBeAbsent();
      }),
    ),
);

it.effect("a long history puts only the newest rows in the page until it scrolls", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const revisions = Array.makeBy(12, (index) => listed(letterOf(12 - index), 12 - index));
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf(revisions)));
      s.expect(byRole("link", { name: "Revision 12" })).toExist();
      s.expect(byRole("link", { name: "Revision 1" })).toBeAbsent();
    }),
  ),
);

it.effect("a reader who cannot edit sees the list with no Restore", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(
        HISTORY_PATH,
        Result.succeed(loadedOf(THREE, Option.none(), "comment")),
      );
      s.expect(byRole("link", { name: "Revision 3" })).toExist();
      s.expect(restoreOf(3)).toBeAbsent();
    }),
  ),
);

it.effect("a history that did not load, or is of a PRD in another workspace, says so", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const failed = yield* historyAt(HISTORY_PATH, Result.fail("HTTP 404"));
      failed.expect(byRole("alert")).toHaveText("HTTP 404");
      failed.expect(ROWS).toBeAbsent();

      const elsewhere = yield* historyAt(
        HISTORY_PATH,
        Result.succeed({
          ...loadedOf(),
          view: viewOf(documentOf(DOC.id, "Roadmap", "w_zzzzzzzzzzzz"), MARKDOWN),
        }),
      );
      elsewhere.expect(byRole("alert")).toHaveText("That PRD is not in this workspace.");
      elsewhere.expect(ROWS).toBeAbsent();
    }),
  ),
);

// ONE REVISION

it.effect("opening the earliest revision shows its text under a banner, read-only", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.pipe(followed(`${HISTORY_PATH}/${revisionId("a")}`));
      s.resolve(PushUrl.make({ path: `${HISTORY_PATH}/${revisionId("a")}` }), completed);
      remembered(s);
      s.resolve(
        ReadRevision.make({ document: DOC.id, revision: revisionId("a") }),
        historyMessage(
          HistoryMessage.SettledReadRevision({
            document: DOC.id,
            result: Result.succeed(bodyOf("a", 1, { markdown: FIRST_TEXT })),
            revision: revisionId("a"),
          }),
        ),
      );
      s.pipe(readerMounted(FIRST_TEXT));
      s.expect(data("screen", "revision")).toExist();
      s.expect(data("banner-text")).toHaveText("Revision 1 of 3, by Grace, 3 Nov");
      // The reader holds the text of that revision, not the current one.
      s.expect(byRole("region", { name: "PRD" })).toHaveText(/Ship it as it was/u);
      s.expect(data("read-only")).toExist();
      s.expect(byRole("link", { name: "Back to the history" })).toHaveAttribute(
        "href",
        HISTORY_PATH,
      );
      s.expect(byRole("textbox")).toBeAbsent();
    }),
  ),
);

it.effect(
  "a revision opened at its own address loads with the list, and one that is refused says why",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const path = `${HISTORY_PATH}/${revisionId("b")}`;
        const maybeRevision = Option.some(revisionId("b"));
        const s = yield* historyAt(
          path,
          Result.succeed(
            loadedOf(
              THREE,
              Option.some(bodyOf("b", 2, { author: "ada", at: "2026-11-04T10:00:00.000Z" })),
            ),
          ),
          maybeRevision,
        );
        s.pipe(readerMounted(MARKDOWN));
        s.expect(data("banner-text")).toHaveText("Revision 2 of 3, by Ada, 4 Nov");

        // Another revision of the same document asks for its text alone.
        s.pipe(followed(`${HISTORY_PATH}/${revisionId("c")}`));
        s.resolve(PushUrl.make({ path: `${HISTORY_PATH}/${revisionId("c")}` }), completed);
        remembered(s);
        s.resolve(
          ReadRevision.make({ document: DOC.id, revision: revisionId("c") }),
          historyMessage(
            HistoryMessage.SettledReadRevision({
              document: DOC.id,
              result: Result.fail("HTTP 404"),
              revision: revisionId("c"),
            }),
          ),
        );
        s.expect(byRole("alert")).toHaveText("HTTP 404");
        s.expect(data("banner-text")).toBeAbsent();
      }),
    ),
);

// RESTORE

it.effect("Restore asks first, and Cancel adds nothing", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.expect(QUESTION).toBeAbsent();
      s.click(restoreOf(1));
      s.expect(QUESTION).toHaveText(
        "Restore revision 1, by Grace, 3 Nov?This adds a new revision with this text. Comments, tasks and sharing do not change.RestoreCancel",
      );
      s.click(byRole("button", { name: "Cancel" }));
      s.expect(QUESTION).toBeAbsent();
      expect(waiting(s, "RestoreRevision")).toBe(0);
    }),
  ),
);

it.effect("restoring revision 1 adds revision 4 at the top, with the others still listed", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.click(restoreOf(1));
      s.click(byRole("button", { name: "Restore" }));
      // A second click while it is on its way asks nothing more.
      s.expect(byRole("button", { name: "Restore" })).toBeDisabled();
      // An answer for another revision is not the one it waits for.
      s.keepPending(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
      );
      s.pipe(
        sent(
          settledRestore(
            revisionId("b"),
            Result.succeed(bodyOf("e", 4, { restoredFrom: revisionId("b") })),
          ),
        ),
      );
      s.expect(data("restored")).toBeAbsent();
      s.expect(byRole("button", { name: "Restore" })).toBeDisabled();
      s.resolve(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
        settledRestore(
          revisionId("a"),
          Result.succeed(
            bodyOf("d", 4, {
              at: "2026-11-06T08:00:00.000Z",
              author: "ada",
              restoredFrom: revisionId("a"),
            }),
          ),
        ),
      );
      s.expect(data("restored")).toHaveText("Restored as revision 4.");
      s.expect(QUESTION).toBeAbsent();
      // The new revision is the first of the list.
      s.expect(data("revisions", "prd")).toHaveText(/^Revision 4 by Ada/u);
      s.expect(byRole("link", { name: "Revision 4" })).toExist();
      s.expect(data("restored-from")).toHaveText(", restored from 1");
      s.expect(byRole("link", { name: "Revision 3" })).toExist();
      s.expect(byRole("link", { name: "Revision 2" })).toExist();
      s.expect(byRole("link", { name: "Revision 1" })).toExist();
    }),
  ),
);

it.effect.prop(
  "a restore answered stale shows the current revision's number, adds nothing and keeps the list",
  [Schema.Int.check(Schema.isBetween({ maximum: 99_999, minimum: 5 }))],
  ([number]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
        s.click(restoreOf(2));
        s.click(byRole("button", { name: "Restore" }));
        s.resolve(
          RestoreRevision.make({
            base: revisionId("c"),
            document: DOC.id,
            revision: revisionId("b"),
          }),
          settledRestore(
            revisionId("b"),
            Result.fail(SaveFailure.Stale({ current: bodyOf("d", number) })),
          ),
        );
        s.expect(data("restore-error")).toHaveText(
          `Someone saved revision ${number} while you were looking. Nothing was restored.`,
        );
        s.expect(data("restored")).toBeAbsent();
        s.expect(QUESTION).toBeAbsent();
        s.expect(byRole("link", { name: "Revision 3" })).toExist();
        // Their revision is listed, so the next restore is on top of it, and the list is asked
        // for again, since more than theirs may have been saved.
        s.expect(byRole("link", { name: `Revision ${number}` })).toExist();
        s.resolve(
          ReloadRevisions.make({ document: DOC.id, isSpecListed: false }),
          historyMessage(
            HistoryMessage.SettledReload({
              document: DOC.id,
              result: Result.succeed(
                Array.prependAll(THREE, [listed("d", number), listed("f", number - 1)]),
              ),
            }),
          ),
        );
        s.expect(byRole("link", { name: `Revision ${number - 1}` })).toExist();
        s.expect(data("restore-error")).toHaveText(
          `Someone saved revision ${number} while you were looking. Nothing was restored.`,
        );
        s.click(restoreOf(2));
        s.click(byRole("button", { name: "Restore" }));
        s.resolve(
          RestoreRevision.make({
            base: revisionId("d"),
            document: DOC.id,
            revision: revisionId("b"),
          }),
          settledRestore(revisionId("b"), Result.fail(SaveFailure.Refused({ message: "No." }))),
        );
        s.expect(data("restore-error")).toHaveText("No.");
      }),
    ),
);

it.effect(
  "restoring from a revision's own page goes back to the list with the new revision on top",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const path = `${HISTORY_PATH}/${revisionId("a")}`;
        const s = yield* historyAt(
          path,
          Result.succeed(loadedOf(THREE, Option.some(bodyOf("a", 1)))),
          Option.some(revisionId("a")),
        );
        s.pipe(readerMounted(MARKDOWN));
        s.click(restoreOf(1));
        s.click(byRole("button", { name: "Restore" }));
        s.resolve(
          RestoreRevision.make({
            base: revisionId("c"),
            document: DOC.id,
            revision: revisionId("a"),
          }),
          settledRestore(
            revisionId("a"),
            Result.succeed(bodyOf("d", 4, { restoredFrom: revisionId("a") })),
          ),
        );
        s.resolve(PushUrl.make({ path: HISTORY_PATH }), completed);
        remembered(s);
        s.expect(data("screen", "history")).toExist();
        s.expect(data("restored")).toHaveText("Restored as revision 4.");
        s.expect(byRole("link", { name: "Revision 4" })).toExist();
      }),
    ),
);

it.effect("an answer nobody asked for and a Confirm with no question change nothing", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.pipe(
        sent(
          settledRestore(
            revisionId("a"),
            Result.succeed(bodyOf("d", 4, { restoredFrom: revisionId("a") })),
          ),
        ),
      );
      s.pipe(sent(historyMessage(HistoryMessage.ClickedConfirmRestore())));
      s.expect(byRole("link", { name: "Revision 4" })).toBeAbsent();
      s.expect(data("restored")).toBeAbsent();
      expect(waiting(s, "RestoreRevision")).toBe(0);
    }),
  ),
);

it.effect.prop(
  "with no history open, every message of the history changes nothing and asks for nothing",
  [Schema.String],
  ([text]) =>
    inHostedBuild(
      Effect.sync(() => {
        const model = init().model;
        const messages = [
          HistoryMessage.ClickedCancelRestore(),
          HistoryMessage.ClickedConfirmRestore(),
          HistoryMessage.ClickedRestore({ revision: text }),
          HistoryMessage.SettledReadRevision({
            document: DOC.id,
            result: Result.succeed(bodyOf("a", 1, { markdown: text })),
            revision: revisionId("a"),
          }),
          HistoryMessage.SettledRestore({
            document: DOC.id,
            result: Result.succeed(bodyOf("d", 4)),
            revision: revisionId("a"),
          }),
        ];
        Array.forEach(messages, (message) => {
          const returned = update(model, hostedMessage(HostedMessage.History({ message })));
          expect(returned.model).toEqual(model);
          expect(Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => [])).toEqual([]);
        });
      }),
    ),
);

it.effect("a restore that finds the text already current says nothing was added", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.click(restoreOf(3));
      s.click(byRole("button", { name: "Restore" }));
      s.resolve(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("c"),
        }),
        settledRestore(revisionId("c"), Result.succeed(bodyOf("c", 3))),
      );
      s.expect(data("unchanged")).toHaveText("Nothing was added: that text is already revision 3.");
      s.expect(data("restored")).toBeAbsent();
      s.expect(byRole("link", { name: "Revision 4" })).toBeAbsent();
    }),
  ),
);

it.effect("a question about one revision is dropped when another revision is opened", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.click(restoreOf(1));
      s.expect(QUESTION).toExist();
      s.pipe(followed(`${HISTORY_PATH}/${revisionId("b")}`));
      s.resolve(PushUrl.make({ path: `${HISTORY_PATH}/${revisionId("b")}` }), completed);
      remembered(s);
      s.resolve(
        ReadRevision.make({ document: DOC.id, revision: revisionId("b") }),
        historyMessage(
          HistoryMessage.SettledReadRevision({
            document: DOC.id,
            result: Result.succeed(bodyOf("b", 2)),
            revision: revisionId("b"),
          }),
        ),
      );
      s.pipe(readerMounted(MARKDOWN));
      // Confirm cannot restore revision 1 under revision 2's banner.
      s.expect(QUESTION).toBeAbsent();
      expect(waiting(s, "RestoreRevision")).toBe(0);
    }),
  ),
);

it.effect("a restore that finishes after another revision was opened leaves the reader there", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const path = `${HISTORY_PATH}/${revisionId("a")}`;
      const s = yield* historyAt(
        path,
        Result.succeed(loadedOf(THREE, Option.some(bodyOf("a", 1)))),
        Option.some(revisionId("a")),
      );
      s.pipe(readerMounted(MARKDOWN));
      s.click(restoreOf(1));
      s.click(byRole("button", { name: "Restore" }));
      s.keepPending(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
      );
      s.pipe(followed(`${HISTORY_PATH}/${revisionId("b")}`));
      s.resolve(PushUrl.make({ path: `${HISTORY_PATH}/${revisionId("b")}` }), completed);
      remembered(s);
      s.resolve(
        ReadRevision.make({ document: DOC.id, revision: revisionId("b") }),
        historyMessage(
          HistoryMessage.SettledReadRevision({
            document: DOC.id,
            result: Result.succeed(bodyOf("b", 2)),
            revision: revisionId("b"),
          }),
        ),
      );
      s.pipe(readerMounted(MARKDOWN));
      s.resolve(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
        settledRestore(
          revisionId("a"),
          Result.succeed(bodyOf("d", 4, { restoredFrom: revisionId("a") })),
        ),
      );
      // Still on revision 2, whose banner now counts the new revision.
      s.expect(data("screen", "revision")).toExist();
      s.expect(data("banner-text")).toHaveText("Revision 2 of 4, by Grace, 3 Nov");
    }),
  ),
);

it.effect("the same PRD under another workspace's address is loaded again, and refused", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      const elsewhere = `/w/w_zzzzzzzzzzzz/d/doc_cccccccccccc/history`;
      s.pipe(followed(elsewhere));
      s.resolve(PushUrl.make({ path: elsewhere }), completed);
      s.resolve(
        LoadHistory.make({ document: DOC.id, maybeRevision: Option.none() }),
        settledLoad(Result.succeed(loadedOf())),
      );
      s.expect(byRole("alert")).toHaveText("That PRD is not in this workspace.");
      s.expect(ROWS).toBeAbsent();
    }),
  ),
);

it.effect("a history reload that arrives after a later restore does not hide it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.click(restoreOf(2));
      s.click(byRole("button", { name: "Restore" }));
      s.resolve(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("b"),
        }),
        settledRestore(
          revisionId("b"),
          Result.fail(SaveFailure.Stale({ current: bodyOf("d", 4) })),
        ),
      );
      // The reload is still out when the person restores again, on top of revision 4.
      s.keepPending(ReloadRevisions.make({ document: DOC.id, isSpecListed: false }));
      s.click(restoreOf(2));
      s.click(byRole("button", { name: "Restore" }));
      s.resolve(
        RestoreRevision.make({
          base: revisionId("d"),
          document: DOC.id,
          revision: revisionId("b"),
        }),
        settledRestore(
          revisionId("b"),
          Result.succeed(bodyOf("e", 5, { restoredFrom: revisionId("b") })),
        ),
      );
      s.resolve(
        ReloadRevisions.make({ document: DOC.id, isSpecListed: false }),
        historyMessage(
          HistoryMessage.SettledReload({
            document: DOC.id,
            result: Result.succeed(Array.prepend(THREE, listed("d", 4))),
          }),
        ),
      );
      s.expect(byRole("link", { name: "Revision 5" })).toExist();
      s.expect(data("revisions", "prd")).toHaveText(/^Revision 5 /u);
    }),
  ),
);

// WHAT THE REVIEW FOUND

it.effect("a revision opened at its own address folds its sections like any PRD", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const maybeRevision = Option.some(revisionId("b"));
      const s = yield* historyAt(
        `${HISTORY_PATH}/${revisionId("b")}`,
        Result.succeed(loadedOf(THREE, Option.some(bodyOf("b", 2)))),
        maybeRevision,
      );
      s.pipe(readerMounted(MARKDOWN));
      s.expect(byRole("region", { name: "PRD" })).toHaveText(/Ship the first version/u);
      s.expect(data("prd-prose")).toExist();
      s.click(data("prd-condense"));
      s.expect(data("prd-prose")).toBeAbsent();
    }),
  ),
);

it.effect("a revision saved after the list was read joins it, and can be restored", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.pipe(followed(`${HISTORY_PATH}/${revisionId("d")}`));
      s.resolve(PushUrl.make({ path: `${HISTORY_PATH}/${revisionId("d")}` }), completed);
      remembered(s);
      s.resolve(
        ReadRevision.make({ document: DOC.id, revision: revisionId("d") }),
        historyMessage(
          HistoryMessage.SettledReadRevision({
            document: DOC.id,
            result: Result.succeed(bodyOf("d", 4)),
            revision: revisionId("d"),
          }),
        ),
      );
      s.pipe(readerMounted(MARKDOWN));
      s.expect(data("banner-text")).toHaveText("Revision 4 of 4, by Grace, 3 Nov");
      expect(waiting(s, "ReloadRevisions")).toBe(1);
      s.resolve(
        ReloadRevisions.make({ document: DOC.id, isSpecListed: false }),
        historyMessage(
          HistoryMessage.SettledReload({
            document: DOC.id,
            result: Result.succeed(Array.prepend(THREE, listed("d", 4))),
          }),
        ),
      );
      s.click(byRole("button", { name: "Restore revision 4" }));
      s.expect(QUESTION).toExist();
    }),
  ),
);

it.effect("a restore is on top of the revision shown when its question opened", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.click(restoreOf(2));
      // A newer save reaches the list while the question is open.
      s.pipe(
        sent(
          historyMessage(
            HistoryMessage.SettledReload({
              document: DOC.id,
              result: Result.succeed(Array.prepend(THREE, listed("d", 4))),
            }),
          ),
        ),
      );
      s.click(byRole("button", { name: "Restore" }));
      s.resolve(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("b"),
        }),
        settledRestore(
          revisionId("b"),
          Result.fail(SaveFailure.Stale({ current: bodyOf("d", 4) })),
        ),
      );
      s.expect(byRole("alert")).toHaveText(/Someone saved revision 4/u);
      s.resolve(
        ReloadRevisions.make({ document: DOC.id, isSpecListed: false }),
        historyMessage(
          HistoryMessage.SettledReload({
            document: DOC.id,
            result: Result.succeed(Array.prepend(THREE, listed("d", 4))),
          }),
        ),
      );
    }),
  ),
);

it.effect("a restore whose revision a reload listed first still says it was restored", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
      s.click(restoreOf(1));
      s.click(byRole("button", { name: "Restore" }));
      s.keepPending(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
      );
      s.pipe(
        sent(
          historyMessage(
            HistoryMessage.SettledReload({
              document: DOC.id,
              result: Result.succeed(Array.prepend(THREE, listed("d", 4))),
            }),
          ),
        ),
      );
      s.resolve(
        RestoreRevision.make({
          base: revisionId("c"),
          document: DOC.id,
          revision: revisionId("a"),
        }),
        settledRestore(
          revisionId("a"),
          Result.succeed(bodyOf("d", 4, { restoredFrom: revisionId("a") })),
        ),
      );
      s.expect(data("restored")).toHaveText("Restored as revision 4.");
      s.expect(data("unchanged")).toBeAbsent();
    }),
  ),
);

it.effect(
  "reading a spec revision of a document listed without one asks for the spec's list too",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* historyAt(HISTORY_PATH, Result.succeed(loadedOf()));
        s.pipe(followed(`${HISTORY_PATH}/${revisionId("s")}`));
        s.resolve(PushUrl.make({ path: `${HISTORY_PATH}/${revisionId("s")}` }), completed);
        remembered(s);
        s.resolve(
          ReadRevision.make({ document: DOC.id, revision: revisionId("s") }),
          historyMessage(
            HistoryMessage.SettledReadRevision({
              document: DOC.id,
              result: Result.succeed(bodyOf("s", 1, { kind: "spec" })),
              revision: revisionId("s"),
            }),
          ),
        );
        s.pipe(readerMounted(MARKDOWN));
        s.resolve(
          ReloadRevisions.make({ document: DOC.id, isSpecListed: true }),
          historyMessage(
            HistoryMessage.SettledReload({ document: DOC.id, result: Result.succeed([]) }),
          ),
        );
      }),
    ),
);
