import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Effect, Option, Result } from "effect";

import { Viewer } from "../../src/app.ts";
import { LoadWorkspace } from "../../src/hosted/documents.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { hostedMessage } from "../../src/message.ts";
import { ReplaceUrl } from "../../src/route.ts";
import { Message } from "../../src/message.ts";
import { byRole, viewerProps } from "../fixtures.ts";
import {
  ACME,
  PERSONAL,
  documentOf,
  inHostedBuild,
  loadedOf,
  meOf,
  signedIn,
  workspaceLoaded,
} from "./support.ts";

// Landing a new member (spec.hosted-launch.local-development.sign-in-and-seed-data): with no last
// workspace, a person whose personal workspace has no PRD and who belongs to one team workspace
// lands on that team workspace.

const completed = Message.CompletedNavigation();
const remembered = (id: string) =>
  [
    RememberWorkspace.make({ id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  ] as const;

const ROADMAP = documentOf("doc_cccccccccccc", "Roadmap", ACME.id);
const LAUNCH = documentOf("doc_dddddddddddd", "Launch plan", ACME.id);

it.effect("an empty personal workspace and one team workspace land on the team's list", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME])));
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([]))),
      );
      s.resolve(ReplaceUrl.make({ path: `/w/${ACME.id}` }), completed);
      s.resolve(...remembered(ACME.id));
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: ACME.id }),
        workspaceLoaded(ACME.id, Result.succeed(loadedOf([ROADMAP, LAUNCH]))),
      );
      s.expect(byRole("link", { name: /Roadmap/ })).toExist();
      s.expect(byRole("link", { name: /Launch plan/ })).toExist();
    }),
  ),
);

it.effect("a personal workspace with a PRD stays the home, and is remembered once listed", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME])));
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(
          PERSONAL.id,
          Result.succeed(loadedOf([documentOf("doc_eeeeeeeeeeee", "Notes")])),
        ),
      );
      s.resolve(...remembered(PERSONAL.id));
      s.expect(byRole("link", { name: /Notes/ })).toExist();
    }),
  ),
);

it.effect("a remembered personal workspace stays the home when it is empty", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME]), Option.some(PERSONAL.id)));
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.resolve(...remembered(PERSONAL.id));
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([]))),
      );
      s.expect(byRole("button", { name: "Write a PRD" })).toExist();
    }),
  ),
);

it.effect("a saved workspace the person no longer belongs to does not stop the team landing", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME]), Option.some("w_zzzzzzzzzzzz")));
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([]))),
      );
      s.resolve(ReplaceUrl.make({ path: `/w/${ACME.id}` }), completed);
      s.resolve(...remembered(ACME.id));
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: ACME.id }),
        workspaceLoaded(ACME.id, Result.succeed(loadedOf([ROADMAP]))),
      );
      s.expect(byRole("link", { name: /Roadmap/ })).toExist();
    }),
  ),
);

it.effect("with two team workspaces, the personal one stays", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(
        LoadMe,
        signedIn(meOf([PERSONAL, ACME, { ...ACME, id: "w_cccccccccccc", name: "Beta" }])),
      );
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.resolve(...remembered(PERSONAL.id));
      s.resolve(
        LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
        workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([]))),
      );
      // No move to a team: the empty personal workspace is what is drawn.
      s.expect(byRole("button", { name: "Write a PRD" })).toExist();
    }),
  ),
);
