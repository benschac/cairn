import {
  Document,
  DocumentView,
  GateApproval,
  PlanRecord,
  Revision,
  RevisionId,
} from "@prddd/contract/hosted";
import { UiStruct } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { it } from "@effect/vitest";
import { Array, Effect, Option, Record, Result, Schema, String, Struct } from "effect";
import { FetchHttpClient } from "effect/http";
import { expect, vi } from "vitest";

import { Viewer } from "../../src/app.ts";
import { demoTrace } from "../../src/demo.ts";
import { fetchApprovals, fetchPlanRecord, fetchRevisions } from "../../src/hosted/api.ts";
import { DocumentsMessage, Opened } from "../../src/hosted/directory.ts";
import { LoadDocument, documentsMessage } from "../../src/hosted/documents.ts";
import { LoadDocLinks } from "../../src/hosted/docLinksUpdate.ts";
import { LoadThreads } from "../../src/hosted/discussionUpdate.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { PlanSource, PlanSourceMessage, type PlanFacts } from "../../src/hosted/plan.ts";
import { LoadPlanSource, planSourceMessage } from "../../src/hosted/planSource.ts";
import { prdTraceOf } from "../../src/hosted/prdTrace.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { approvalsViewOf, planNoticeOf } from "../../src/hosted/view/planSourceView.ts";
import { init } from "../../src/init.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { urlFromString } from "../../src/url.ts";
import { detailView } from "../../src/view/detailView.ts";
import { PressDivider } from "../../src/view/dividerView.ts";
import { INITIAL_WIDTHS } from "../../src/panes.ts";
import { byRole, containing, data, notContaining, prdScrolledTo } from "../fixtures.ts";
import {
  PERSONAL,
  threadsLoaded,
  docLinksLoaded,
  documentOf,
  inHostedBuild,
  meOf,
  signedIn,
} from "./support.ts";

// What a plan says of the PRD revision it was made from, and what an approval says of the one it was
// approved against (spec.hosted-launch.plan-source). The server's routes are not built: the Scenes
// answer each Command the way the spec gives its route.

const DOCUMENT = "doc_cccccccccccc";
const PATH = `/w/${PERSONAL.id}/d/${DOCUMENT}-roadmap`;
const ROADMAP = documentOf(DOCUMENT, "Roadmap");
const MARKDOWN = "# Roadmap\n\n## Goal\n\nShip the first version.\n";
const HASH = String.repeat(64)("a");
const ADA = { name: "Ada", principal: { kind: "user", userId: "u_ada" } } as const;
const PLAN = "plan_aaaaaaaaaaaa";
const HEAD = String.repeat(40)("b");

/** The ID of revision `n` (1 to 9) of the PRD or the spec. */
const revisionId = (n: number) => RevisionId.make(`rev_00000000000${n}`);

/** The PRD as `GET /api/documents/:id` answers, at revision `current`, with or without a plan. */
const viewAt = (current: number, hasPlan = true) =>
  Schema.decodeUnknownSync(DocumentView)(
    Struct.assign(Schema.encodeSync(Document)(ROADMAP), {
      access: "edit",
      current: { prd: revisionId(current), spec: null },
      hasPlan,
      markdown: MARKDOWN,
    }),
  );

/** A plan record made from PRD revision `made`, or from a draft no revision has when `null`. */
const recordFrom = (made: number | null) =>
  Schema.decodeUnknownSync(PlanRecord)({
    documentId: DOCUMENT,
    id: PLAN,
    manifestHash: HASH,
    source: {
      prdHash: Option.getOrNull(Option.map(Option.fromNullOr(made), () => HASH)),
      prdRevision: Option.getOrNull(Option.map(Option.fromNullOr(made), revisionId)),
      specRevision: null,
    },
    uploadedAt: "2026-11-20T10:00:00.000Z",
    uploadedBy: ADA,
  });

/** An approval of `task` made against PRD revision `against`. */
const approvalOf = (task: string, against: number, spec: number | null = null) =>
  Schema.decodeUnknownSync(GateApproval)({
    at: "2026-11-21T10:00:00.000Z",
    by: ADA,
    inputs: {
      head: HEAD,
      plan: PLAN,
      prdRevision: revisionId(against),
      specRevision: Option.getOrNull(Option.map(Option.fromNullOr(spec), revisionId)),
    },
    task,
  });

/** What the Command loads, for a PRD whose revisions are numbered 1 to `upto`. */
const factsOf = (
  made: number | null,
  upto: number,
  approvals: ReadonlyArray<ReturnType<typeof approvalOf>> = [],
): PlanFacts => ({
  approvals,
  numbers: Record.fromEntries(Array.map(Array.range(1, upto), (n) => [revisionId(n), n])),
  record: recordFrom(made),
});

const settled = (result: Result.Result<PlanFacts, string>, document = DOCUMENT) =>
  planSourceMessage(PlanSourceMessage.SettledLoadPlanSource({ document, result }));

/** Ada opens the PRD, which answers with `view`; its plan's facts are what the reader goes on to ask for. */
const opened = (view: ReturnType<typeof viewAt>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: urlFromString(`https://prddd.test${PATH}`),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
    s.resolve(
      RememberWorkspace.make({ id: PERSONAL.id }),
      hostedMessage(HostedMessage.CompletedRememberWorkspace()),
    );
    s.resolve(
      LoadDocument.make({ document: view.id }),
      documentsMessage(
        DocumentsMessage.SettledLoadDocument({ document: view.id, result: Result.succeed(view) }),
      ),
    );
    s.resolve(LoadDocLinks.make({ document: view.id }), docLinksLoaded(view.id));
    s.resolve(LoadThreads.make({ document: view.id }), threadsLoaded(view.id));
    s.pipe(prdScrolledTo("prd.roadmap"));
    return s;
  });

const noticeText = "Plan made from revision 4. The PRD is now at revision 6.";

// THE NOTICE OVER THE SPEC PANE

it.effect(
  "a plan made from revision 4 of a PRD saved twice since shows revision 4 and that it is not current",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* opened(viewAt(6));
        s.expect(data("plan-source")).toBeAbsent();
        s.resolve(
          LoadPlanSource.make({ document: DOCUMENT }),
          settled(Result.succeed(factsOf(4, 6))),
        );
        s.expect(data("plan-source")).toHaveText(containing(noticeText));
        s.expect(data("plan-revision")).toHaveAttribute(
          "href",
          `/w/${PERSONAL.id}/d/${DOCUMENT}/history/${revisionId(4)}`,
        );
        s.expect(data("plan-revision")).toHaveText("See revision 4 in history");
      }),
    ),
);

it.effect("restoring revision 4's text as revision 7 leaves the plan on revision 4", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened(viewAt(7));
      s.resolve(
        LoadPlanSource.make({ document: DOCUMENT }),
        settled(Result.succeed(factsOf(4, 7))),
      );
      s.expect(data("plan-source")).toHaveText(
        containing("Plan made from revision 4. The PRD is now at revision 7."),
      );
    }),
  ),
);

it.effect("a plan made from the current revision shows nothing", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened(viewAt(6));
      s.resolve(
        LoadPlanSource.make({ document: DOCUMENT }),
        settled(Result.succeed(factsOf(6, 6))),
      );
      s.expect(data("plan-source")).toBeAbsent();
    }),
  ),
);

it.effect("a plan made from a draft no revision has says so, whatever the PRD's revision", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened(viewAt(6));
      s.resolve(
        LoadPlanSource.make({ document: DOCUMENT }),
        settled(Result.succeed(factsOf(null, 6))),
      );
      s.expect(data("plan-source")).toHaveText(
        containing("Plan made from a local draft that was never synced."),
      );
      s.expect(data("plan-revision")).toBeAbsent();
    }),
  ),
);

it.effect("a reader who may not open history is told the plan is older, without numbers", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened(viewAt(6));
      s.resolve(
        LoadPlanSource.make({ document: DOCUMENT }),
        settled(Result.succeed(UiStruct.evolve(factsOf(4, 6), { numbers: () => ({}) }))),
      );
      s.expect(data("plan-source")).toHaveText(
        containing("Plan made from an earlier revision. The PRD is newer now."),
      );
      s.expect(data("plan-revision")).toBeAbsent();
    }),
  ),
);

it.effect(
  "a PRD with no plan asks for none, and a plan that did not load says so and can be asked for again",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const none = yield* opened(viewAt(6, false));
        none.expectExact();
        none.expect(data("plan-source")).toBeAbsent();
        const failed = yield* opened(viewAt(6));
        failed.resolve(
          LoadPlanSource.make({ document: DOCUMENT }),
          settled(Result.fail("HTTP 500")),
        );
        failed.expect(data("plan-source", "unchecked")).toHaveText(containing("HTTP 500"));
        failed.click(byRole("button", { name: "Try again" }));
        failed.resolve(
          LoadPlanSource.make({ document: DOCUMENT }),
          settled(Result.succeed(factsOf(4, 6))),
        );
        failed.expect(data("plan-source")).toHaveText(containing(noticeText));
      }),
    ),
);

it.effect("an answer for another PRD leaves the notice as it was", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened(viewAt(6));
      s.resolve(
        LoadPlanSource.make({ document: DOCUMENT }),
        settled(Result.succeed(factsOf(4, 6)), "doc_dddddddddddd"),
      );
      s.expect(data("plan-source")).toBeAbsent();
    }),
  ),
);

it.prop(
  "the notice names the plan's revision and the current one, and only when they differ",
  {
    current: Schema.Int.check(Schema.isBetween({ maximum: 9, minimum: 1 })),
    made: Schema.Int.check(Schema.isBetween({ maximum: 9, minimum: 1 })),
  },
  ({ current, made }) => {
    const notice = planNoticeOf(factsOf(made, 9), revisionId(current));
    expect(Option.map(notice, ({ text }) => text)).toEqual(
      made === current
        ? Option.none()
        : Option.some(`Plan made from revision ${made}. The PRD is now at revision ${current}.`),
    );
  },
);

// THE APPROVALS OF A TASK'S DETAIL

const [FIRST, SECOND] = Array.map(Array.take(demoTrace.tasks, 2), ({ id }) => id);
const TASK = Option.getOrThrow(Option.fromUndefinedOr(FIRST));

/** The task's detail, drawn with the approvals the facts hold for a PRD at revision `current`. */
const detailWith = (facts: PlanFacts, current: number, task = TASK) =>
  inHostedBuild(
    Effect.suspend(() => {
      const view = viewAt(current);
      const base = Option.getOrThrow(
        init(Option.getOrThrow(urlFromString(`https://prddd.test${PATH}`))).model.maybeHosted,
      );
      const hosted = UiStruct.evolve(base, {
        documents: (documents) =>
          UiStruct.evolve(documents, {
            opened: () =>
              Opened.Shown({
                document: view.id,
                trace: prdTraceOf(view.title, view.markdown),
                view,
              }),
          }),
        planSource: () => PlanSource.Shown({ document: view.id, facts }),
      });
      return Effect.tap(
        HtmlScene.make(
          Html.component({ message: Message, model: Schema.Struct({}), name: "Detail" }).make({
            init: () => ({}),
            update: () => ({}),
            view: (h) =>
              detailView(
                h,
                demoTrace,
                [{ id: task, kind: "task" }],
                INITIAL_WIDTHS,
                {},
                {},
                "unified",
                { maybeCopied: Option.none(), trailPaths: [""] },
                approvalsViewOf(h, hosted),
              ),
          }),
          {},
        ),
        (s) => Effect.sync(() => s.expectMount(PressDivider({ pane: "detail" }))),
      );
    }),
  );

it.effect("an approval made against revision 4 of a PRD now at revision 6 says it is older", () =>
  Effect.gen(function* () {
    const s = yield* detailWith(factsOf(4, 6, [approvalOf(TASK, 4)]), 6);
    s.expect(data("approval", "older")).toHaveText(
      containing("Approved against PRD revision 4, before the latest edits."),
    );
    // The inputs it was made against are listed under it.
    s.expect(data("approval")).toHaveText(containing(`Plan ${PLAN}`));
    s.expect(data("approval")).toHaveText(containing(`Commit ${String.takeLeft(7)(HEAD)}`));
  }),
);

it.effect(
  "an approval of revision 4 stays older after revision 4's text is restored as revision 7",
  () =>
    Effect.gen(function* () {
      const s = yield* detailWith(factsOf(4, 7, [approvalOf(TASK, 4)]), 7);
      s.expect(data("approval")).toHaveText(
        containing("Approved against PRD revision 4, before the latest edits."),
      );
    }),
);

it.effect(
  "an approval made against the current revision is not marked, and another task's is not shown",
  () =>
    Effect.gen(function* () {
      const other = Option.getOrThrow(Option.fromUndefinedOr(SECOND));
      const s = yield* detailWith(factsOf(6, 6, [approvalOf(TASK, 6), approvalOf(other, 3)]), 6);
      s.expect(data("approval", "current")).toHaveText(
        containing("Approved against PRD revision 6."),
      );
      s.expect(data("approval", "older")).toBeAbsent();
    }),
);

it.effect(
  "an approval lists its spec revision when the number is known and leaves it out when not",
  () =>
    Effect.gen(function* () {
      const known = yield* detailWith(factsOf(6, 6, [approvalOf(TASK, 6, 3)]), 6);
      known.expect(data("approval")).toHaveText(containing("Spec revision 3"));
      const unknown = yield* detailWith(
        UiStruct.evolve(factsOf(6, 6, [approvalOf(TASK, 6, 3)]), { numbers: () => ({}) }),
        6,
      );
      unknown.expect(data("approval")).toHaveText(containing("Plan plan_"));
      unknown.expect(data("approval", "current")).toHaveText(notContaining("Spec"));
    }),
);

/** The facts of a plan and an approval made against revision `made` of six, with no numbers known. */
const bare = (made: number) =>
  UiStruct.evolve(factsOf(made, 6, [approvalOf(TASK, made)]), { numbers: () => ({}) });

it.effect(
  "without revision numbers an approval says whether it is the current revision or an earlier one",
  () =>
    Effect.gen(function* () {
      const older = yield* detailWith(bare(4), 6);
      older
        .expect(data("approval", "older"))
        .toHaveText(
          containing("Approved against an earlier PRD revision, before the latest edits."),
        );
      const current = yield* detailWith(bare(6), 6);
      current
        .expect(data("approval", "current"))
        .toHaveText(containing("Approved against the current PRD revision."));
    }),
);

it.effect("a task nobody approved has no approvals part", () =>
  Effect.gen(function* () {
    const s = yield* detailWith(factsOf(6, 6), 6);
    s.expect(data("detail-part", "approvals")).toBeAbsent();
  }),
);

// THE ROUTES

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const served = (replies: Record<string, unknown>) => {
  const urls: Array<string> = [];
  vi.stubGlobal("location", new URL("https://prddd.test/"));
  vi.stubGlobal("fetch", (url: URL | string) => {
    urls.push(globalThis.String(url));
    return Promise.resolve(
      new Response(encodeJson(replies[new URL(globalThis.String(url)).pathname]), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
  });
  return urls;
};

const encoded = {
  approval: Schema.encodeSync(GateApproval)(approvalOf(TASK, 4)),
  record: Schema.encodeSync(PlanRecord)(recordFrom(4)),
  revision: Schema.encodeSync(Revision)(
    Schema.decodeSync(Revision)({
      at: "2026-11-02T10:00:00.000Z",
      author: ADA,
      bytes: 12,
      documentId: DOCUMENT,
      hash: HASH,
      id: revisionId(4),
      kind: "prd",
      number: 4,
      parent: null,
      restoredFrom: null,
    }),
  ),
};

it.effect("the record, the approvals and the revisions come from the routes the spec names", () => {
  const urls = served({
    [`/api/documents/${DOCUMENT}/plan`]: { record: encoded.record, snapshot: {} },
    [`/api/documents/${DOCUMENT}/revisions`]: [encoded.revision],
    [`/api/documents/${DOCUMENT}/state`]: { approvals: [encoded.approval], seq: 3 },
  });
  return Effect.gen(function* () {
    const record = yield* fetchPlanRecord(DOCUMENT);
    const approvals = yield* fetchApprovals(DOCUMENT);
    const revisions = yield* fetchRevisions(DOCUMENT, "prd");
    expect(record.source.prdRevision).toBe(revisionId(4));
    expect(Array.map(approvals, (approval) => approval.inputs.prdRevision)).toEqual([
      revisionId(4),
    ]);
    expect(Array.map(revisions, (each) => each.number)).toEqual([4]);
    expect(urls).toEqual([
      `https://prddd.test/api/documents/${DOCUMENT}/plan`,
      `https://prddd.test/api/documents/${DOCUMENT}/state`,
      `https://prddd.test/api/documents/${DOCUMENT}/revisions?kind=prd`,
    ]);
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals())),
  );
});
