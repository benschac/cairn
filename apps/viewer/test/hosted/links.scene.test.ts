import { UiStruct } from "@effect/ui";
import { HtmlScene } from "@effect/ui/html/testing";
import { it } from "@effect/vitest";
import { Array, Effect, Option, Result, Schema } from "effect";
import { expect } from "vitest";

import { Viewer } from "../../src/app.ts";
import { DocLinks, type LinkFacts } from "../../src/hosted/docLinks.ts";
import { LoadDocLinks, docLinksFollowed } from "../../src/hosted/docLinksUpdate.ts";
import { LoadThreads } from "../../src/hosted/discussionUpdate.ts";
import { DocumentsMessage } from "../../src/hosted/directory.ts";
import { LoadDocument, documentsMessage } from "../../src/hosted/documents.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { init } from "../../src/init.ts";
import { hostedMessage } from "../../src/message.ts";
import { urlFromString } from "../../src/url.ts";
import { byRole, containing, data, notContaining, prdScrolledTo, tag } from "../fixtures.ts";
import {
  ACME,
  PERSONAL,
  docLinksLoaded,
  threadsLoaded,
  documentOf,
  inHostedBuild,
  meOf,
  signedIn,
  viewOf,
} from "./support.ts";

// The links between PRDs (spec.hosted-launch.links-between-prds): a `doc:` link resolved against
// what the caller may read, and the PRDs that link here. The server's routes are not built: the
// Scenes answer each Command the way the spec gives its route.

const DOCUMENT = "doc_cccccccccccc";
const PLAN = "doc_dddddddddddd";
const SECRET = "doc_ffffffffffff";
const ACME_PLAN = "doc_hhhhhhhhhhhh";
const PATH = `/w/${PERSONAL.id}/d/${DOCUMENT}-roadmap`;
const ROADMAP = documentOf(DOCUMENT, "Roadmap");
const MARKDOWN = Array.join(
  [
    "# Roadmap",
    "",
    "## Goal",
    "",
    `See [the launch plan](doc:${PLAN}#prd.goal), [the hidden plan](doc:${SECRET}) and [the Acme plan](doc:${ACME_PLAN}).`,
    "",
    "```md",
    `[in a fence](doc:${PLAN}#prd.goal)`,
    "```",
    "",
  ],
  "\n",
);

const FACTS: LinkFacts = {
  backlinks: [
    {
      id: "doc_gggggggggggg",
      section: "prd.intro",
      sectionTitle: "Intro",
      title: "Overview",
      workspaceId: ACME.id,
    },
  ],
  links: [
    {
      excerpt: "Ship in March.",
      href: `doc:${PLAN}#prd.goal`,
      sectionTitle: "Goal",
      state: "readable",
      title: "Launch plan",
    },
    { href: `doc:${SECRET}`, state: "unavailable" },
    {
      excerpt: "",
      href: `doc:${ACME_PLAN}`,
      sectionTitle: null,
      state: "readable",
      title: "Acme plan",
      workspaceId: ACME.id,
    },
  ],
};

/** Ada opens the PRD, which answers with `MARKDOWN`; its links are what the reader goes on to ask for. */
const opened = () =>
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
      LoadDocument.make({ document: DOCUMENT }),
      documentsMessage(
        DocumentsMessage.SettledLoadDocument({
          document: DOCUMENT,
          result: Result.succeed(viewOf(ROADMAP, MARKDOWN)),
        }),
      ),
    );
    s.resolve(LoadThreads.make({ document: DOCUMENT }), threadsLoaded(DOCUMENT));
    s.pipe(prdScrolledTo("prd.roadmap"));
    return s;
  });

it.effect("a member who can read both PRDs sees the link resolved and the backlink", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened();
      s.resolve(
        LoadDocLinks.make({ document: DOCUMENT }),
        docLinksLoaded(DOCUMENT, Result.succeed(FACTS)),
      );
      const link = byRole("link", { name: "the launch plan" });
      s.expect(link).toHaveAttribute(
        "href",
        `/w/${PERSONAL.id}/d/${PLAN}-launch-plan/section/prd.goal`,
      );
      s.expect(byRole("link", { name: "the Acme plan" })).toHaveAttribute(
        "href",
        `/w/${ACME.id}/d/${ACME_PLAN}-acme-plan`,
      );
      s.expect(link).toHaveAttribute("title", "Launch plan");
      s.expect(data("backlinks")).toHaveText(containing("Overview"));
      s.expect(data("backlinks")).toHaveText(containing("Intro"));
      s.expect(byRole("link", { name: "Overview" })).toHaveAttribute(
        "href",
        `/w/${ACME.id}/d/doc_gggggggggggg-overview/section/prd.intro`,
      );
    }),
  ),
);

it.effect("a target the reader cannot read keeps the author's text, then a No access chip", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened();
      s.resolve(
        LoadDocLinks.make({ document: DOCUMENT }),
        docLinksLoaded(DOCUMENT, Result.succeed(FACTS)),
      );
      s.expect(data("doc-link", "unavailable")).toHaveText("the hidden plan No access");
      s.expect(byRole("link", { name: "the hidden plan" })).toBeAbsent();
      s.expect(data("doc-link", "unavailable")).toHaveText(notContaining("Launch"));
      s.expect(data("no-access")).toHaveCount(1);
    }),
  ),
);

it.effect("a link in a fence is code, and a link before its answer arrives has no address", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened();
      s.expect(data("doc-link")).toBeAbsent();
      s.expect(byRole("link", { name: "the launch plan" })).toBeAbsent();
      s.resolve(
        LoadDocLinks.make({ document: DOCUMENT }),
        docLinksLoaded(DOCUMENT, Result.succeed(FACTS)),
      );
      s.expect(data("doc-link", "readable")).toHaveCount(2);
      s.expect(tag("pre")).toHaveText(containing(`[in a fence](doc:${PLAN}#prd.goal)`));
    }),
  ),
);

it.effect("a PRD nothing links to shows no backlinks list", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened();
      s.resolve(
        LoadDocLinks.make({ document: DOCUMENT }),
        docLinksLoaded(DOCUMENT, Result.succeed(UiStruct.evolve(FACTS, { backlinks: () => [] }))),
      );
      s.expect(data("backlinks")).toBeAbsent();
    }),
  ),
);

it.effect("links that did not load say so and can be asked for again", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* opened();
      s.resolve(
        LoadDocLinks.make({ document: DOCUMENT }),
        docLinksLoaded(DOCUMENT, Result.fail("HTTP 500")),
      );
      s.expect(data("backlinks", "unchecked")).toHaveText(containing("HTTP 500"));
      s.click(byRole("button", { name: "Try again" }));
      s.resolve(
        LoadDocLinks.make({ document: DOCUMENT }),
        docLinksLoaded(DOCUMENT, Result.succeed(FACTS)),
      );
      s.expect(data("backlinks", "unchecked")).toBeAbsent();
      s.expect(data("backlinks")).toHaveText(containing("Overview"));
    }),
  ),
);

it.effect.prop(
  "an answer for another PRD leaves the links as they were",
  [Schema.String.check(Schema.isMinLength(1))],
  ([other]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* opened();
        s.resolve(
          LoadDocLinks.make({ document: DOCUMENT }),
          docLinksLoaded(`${DOCUMENT}-${other}`, Result.succeed(FACTS)),
        );
        s.expect(data("backlinks")).toBeAbsent();
        s.expect(data("doc-link")).toBeAbsent();
      }),
    ),
);

it.effect("no links are asked for while no PRD is shown", () =>
  inHostedBuild(
    Effect.sync(() => {
      const { model } = init(Option.getOrThrow(urlFromString(`https://prddd.test${PATH}`)));
      const followed = docLinksFollowed({ model });
      expect(followed.commands).toBeUndefined();
      expect(
        Option.map(followed.model.maybeHosted, (hosted) => DocLinks.guards.Idle(hosted.docLinks)),
      ).toEqual(Option.some(true));
    }),
  ),
);
