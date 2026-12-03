import { TaskId } from "@prddd/contract";
import { WaysIn } from "@prddd/contract/hosted";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import { Array, Effect, Option, Result, Schema, String } from "effect";
import { FetchHttpClient } from "effect/http";
import { HtmlScene } from "@effect/ui/html/testing";

import { Viewer } from "../../src/app.ts";
import { Refused, fetchIdentity } from "../../src/hosted/api.ts";
import { DocumentsMessage } from "../../src/hosted/directory.ts";
import { LoadDocument, LoadWorkspace, documentsMessage } from "../../src/hosted/documents.ts";
import { LoadEditor, editorMessage } from "../../src/hosted/editor.ts";
import { LoadHistory, historyMessage } from "../../src/hosted/history.ts";
import { HistoryMessage } from "../../src/hosted/historyModel.ts";
import { EditorMessage } from "../../src/hosted/editorModel.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { Account, Identity, KNOWN_WAYS, Provider, Way, WAYS } from "../../src/hosted/model.ts";
import {
  CreateWorkspace,
  LoadMe,
  RememberWorkspace,
  RequestMagicLink,
  SignInWithProvider,
} from "../../src/hosted/update.ts";
import { pathOfRoute } from "../../src/hosted/route.ts";
import { init } from "../../src/init.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import type { Model } from "../../src/model.ts";
import { LoadUrl, PushUrl, ReplaceUrl } from "../../src/route.ts";
import { update } from "../../src/update.ts";
import { urlFromString } from "../../src/url.ts";
import { SCREEN_ATTRIBUTE } from "../../src/public-article.ts";
import { attr, byRole, data, viewerProps, type ViewerSteps } from "../fixtures.ts";
import {
  ACME,
  PERSONAL,
  answering,
  answeringEach,
  decodeWorkspace,
  inHostedBuild,
  loadedOf,
  meOf,
  signedIn,
  signedOut,
  workspaceLoaded,
} from "./support.ts";

const completed = Message.CompletedNavigation();

/** The browser stored the workspace a person opened. */
const remembered = (id: string) => (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** Opening a workspace also asks for its PRDs, which this one has none of. */
const workspaceOpened = (id: string) => (s: ViewerSteps) =>
  s
    .pipe(remembered(id))
    .resolve(
      LoadWorkspace.make({ filter: "", workspace: id }),
      workspaceLoaded(id, Result.succeed(loadedOf([]))),
    );

/** The scene of the hosted viewer opened at `path`, with its first `GET /api/me` still out. */
const openedAt = (path: string) =>
  HtmlScene.make(Viewer, {
    maybeUrl: urlFromString(`https://prddd.test${path}`),
  });

const settledLoad = (result: Result.Result<Identity, string>) =>
  hostedMessage(HostedMessage.SettledLoadMe({ result }));

// THE WORKSPACE SWITCHER

it.effect(
  "after sign-up the switcher shows the personal workspace; a team workspace named Acme makes it show both, and choosing Acme switches to it",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        // Nothing is known of the person until `GET /api/me` answers.
        s.expect(byRole("status")).toHaveText("Checking who is signed in...");
        s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
        // `/` goes on to the personal workspace, replacing itself in the history.
        s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
        s.pipe(workspaceOpened(PERSONAL.id));
        s.expect(data("screen", "workspace")).toExist();
        s.expect(byRole("heading", { name: PERSONAL.name })).toExist();
        s.expect(data("workspace")).toBeAbsent();
        s.click(byRole("button", { name: PERSONAL.name }));
        s.expect(data("workspace")).toHaveCount(1);
        s.expect(data("workspace", PERSONAL.id)).toHaveText(PERSONAL.name);
        s.click(byRole("button", { name: "New team workspace…" }));
        s.type(byRole("textbox", { name: "Workspace name" }), "Acme");
        s.click(byRole("button", { name: "Create" }));
        s.expectExact(CreateWorkspace.make({ name: "Acme" }));
        // The name stays put and cannot be sent twice while the request is out.
        s.expect(byRole("textbox", { name: "Workspace name" })).toHaveAttribute("disabled");
        s.resolve(
          CreateWorkspace.make({ name: "Acme" }),
          hostedMessage(
            HostedMessage.SettledCreateWorkspace({ result: Result.succeed(decodeWorkspace(ACME)) }),
          ),
        );
        // The form has done its work: the switcher lists the workspaces again, with the way to make another.
        s.expect(byRole("textbox", { name: "Workspace name" })).toBeAbsent();
        s.expect(byRole("button", { name: "New team workspace…" })).toExist();
        s.expect(data("workspace")).toHaveCount(2);
        s.expect(data("workspace", ACME.id)).toHaveText("Acme");
        s.expect(data("workspace", PERSONAL.id)).toHaveText(PERSONAL.name);
        s.click(byRole("button", { name: "Acme" }));
        s.resolve(PushUrl.make({ path: `/w/${ACME.id}` }), completed);
        s.pipe(workspaceOpened(ACME.id));
        // Acme's screen is open, and the switcher is shut and names it.
        s.expect(byRole("heading", { name: "Acme" })).toExist();
        s.expect(data("workspace")).toBeAbsent();
        s.expect(byRole("button", { name: "Acme" })).toExist();
      }),
    ),
);

it.effect("a workspace the server refuses to create stays in the form with the reason", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.pipe(workspaceOpened(PERSONAL.id));
      s.click(byRole("button", { name: PERSONAL.name }));
      s.click(byRole("button", { name: "New team workspace…" }));
      s.type(byRole("textbox", { name: "Workspace name" }), " Acme ");
      s.click(byRole("button", { name: "Create" }));
      // The name goes as typed, without the spaces around it.
      s.resolve(
        CreateWorkspace.make({ name: "Acme" }),
        hostedMessage(
          HostedMessage.SettledCreateWorkspace({ result: Result.fail("Name already used.") }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("Name already used.");
      // The form stays, ready for another name.
      s.expect(byRole("textbox", { name: "Workspace name" })).toHaveAttribute("disabled", false);
      s.click(byRole("button", { name: "Cancel" }));
      s.expect(byRole("textbox", { name: "Workspace name" })).toBeAbsent();
      s.expect(data("workspace")).toHaveCount(1);
    }),
  ),
);

// THE ROUTES

it.effect(
  "a signed-in person at `/` goes to the workspace they last opened, if it is still theirs",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        s.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME]), Option.some(ACME.id)));
        s.resolve(ReplaceUrl.make({ path: `/w/${ACME.id}` }), completed);
        s.pipe(workspaceOpened(ACME.id));
        s.expect(byRole("heading", { name: "Acme" })).toExist();

        const t = yield* HtmlScene.make(Viewer, viewerProps);
        // A workspace the person has left is not where they go.
        t.resolve(LoadMe, signedIn(meOf([PERSONAL]), Option.some(ACME.id)));
        t.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
        t.pipe(workspaceOpened(PERSONAL.id));
        t.expect(byRole("heading", { name: PERSONAL.name })).toExist();
      }),
    ),
);

const SCREENS: ReadonlyArray<readonly [path: string, screen: string]> = [
  [`/w/${PERSONAL.id}`, "workspace"],
  ["/w/w_zzzzzzzzzzzz", "workspace-missing"],
  [`/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`, "reader"],
  [`/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap/prd/prd.goal`, "reader"],
  [`/w/${PERSONAL.id}/d/doc_cccccccccccc/edit`, "edit"],
  [`/w/${PERSONAL.id}/d/doc_cccccccccccc/history`, "history"],
  [`/w/${PERSONAL.id}/d/doc_cccccccccccc/history/rev_dddddddddddd`, "revision"],
  ["/shared", "shared"],
  ["/explore", "explore"],
  ["/nowhere", "not-found"],
];

it.effect.each(SCREENS)(
  "a signed-in person at %s sees the %s screen, and no demo content",
  ([path, screen]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedAt(path);
        s.resolve(LoadMe, signedIn(meOf([PERSONAL])));
        // A workspace the person belongs to is the one they come back to.
        if (String.includes(PERSONAL.id)(path)) s.pipe(remembered(PERSONAL.id));
        // A workspace asks for its PRDs, and a PRD for its text, which here is not there.
        if (screen === "workspace") {
          s.resolve(
            LoadWorkspace.make({ filter: "", workspace: PERSONAL.id }),
            workspaceLoaded(PERSONAL.id, Result.succeed(loadedOf([]))),
          );
        }
        if (screen === "reader") {
          s.resolve(
            LoadDocument.make({ document: "doc_cccccccccccc" }),
            documentsMessage(
              DocumentsMessage.SettledLoadDocument({
                document: "doc_cccccccccccc",
                result: Result.fail("There is no such PRD."),
              }),
            ),
          );
        }
        if (screen === "edit") {
          s.resolve(
            LoadEditor.make({ document: "doc_cccccccccccc", kind: "prd" }),
            editorMessage(
              EditorMessage.SettledLoad({
                document: "doc_cccccccccccc",
                kind: "prd",
                result: Result.fail("There is no such PRD."),
              }),
            ),
          );
        }
        if (screen === "history" || screen === "revision") {
          const maybeRevision =
            screen === "revision" ? Option.some("rev_dddddddddddd") : Option.none<string>();
          s.resolve(
            LoadHistory.make({ document: "doc_cccccccccccc", maybeRevision }),
            historyMessage(
              HistoryMessage.SettledLoad({
                document: "doc_cccccccccccc",
                maybeRevision,
                result: Result.fail("There is no such PRD."),
              }),
            ),
          );
        }
        s.expect(data("screen", screen)).toExist();
        s.expect(data("reader")).toBeAbsent();
        s.expect(byRole("region", { name: "PRD" })).toBeAbsent();
      }),
    ),
);

it.effect("Back to an address the build has a screen for opens it, and writes no history", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedAt(`/w/${PERSONAL.id}`);
      s.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME])));
      s.pipe(workspaceOpened(PERSONAL.id));
      s.expect(byRole("heading", { name: PERSONAL.name })).toExist();
      s.subscription(
        "address",
        Message.ChangedUrl({
          url: { hash: "", pathname: `/w/${ACME.id}`, search: "" },
        }),
      );
      // A workspace opened by Back is the one `/` goes to next time, though no history is written.
      s.pipe(workspaceOpened(ACME.id));
      s.expect(byRole("heading", { name: "Acme" })).toExist();
      s.subscription(
        "address",
        Message.ChangedUrl({ url: { hash: "", pathname: "/shared", search: "" } }),
      );
      s.expect(byRole("heading", { name: "Shared with you" })).toExist();
    }),
  ),
);

it.effect('"Shared with you" lists what was shared, and the switcher opens it', () =>
  inHostedBuild(
    Effect.gen(function* () {
      const shared = meOf(
        [PERSONAL],
        [{ access: "read", id: "doc_cccccccccccc", title: "Roadmap", workspaceName: "Acme" }],
      );
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedIn(shared));
      s.resolve(ReplaceUrl.make({ path: `/w/${PERSONAL.id}` }), completed);
      s.pipe(workspaceOpened(PERSONAL.id));
      s.click(byRole("button", { name: PERSONAL.name }));
      s.click(byRole("button", { name: "Shared with you" }));
      s.resolve(PushUrl.make({ path: "/shared" }), completed);
      s.expect(byRole("listitem")).toHaveText("Roadmap in Acme");
      // The switcher is shut, and its button says where the person is.
      s.expect(byRole("button", { name: "Shared with you" })).toExist();
      s.expect(data("workspace")).toBeAbsent();
    }),
  ),
);

// SIGNING IN

const offered = Schema.Array(Way);

const encodeWays = Schema.encodeSync(Schema.fromJsonString(WaysIn));

it.effect.prop("a signed-out person sees only the ways in that are on", [offered], ([listed]) =>
  inHostedBuild(
    Effect.gen(function* () {
      const ways = Array.dedupe(listed);
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedOut(ways));
      s.expect(data("sign-in")).toExist();
      s.expect(byRole("alert")).toBeAbsent();
      s.expect(data("reader")).toBeAbsent();
      Array.forEach(KNOWN_WAYS, (way) =>
        Array.contains(ways, way)
          ? s.expect(data("way", way)).toExist()
          : s.expect(data("way", way)).toBeAbsent(),
      );
      // The screen is the ways it was told of, and nothing else to click.
      s.expect(byRole("button")).toHaveCount(Array.length(ways));
    }),
  ),
);

it.effect("a signed-out person with no way in is told so", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedOut([]));
      s.expect(byRole("status")).toHaveText("No way in is turned on here.");
    }),
  ),
);

it.effect("asking for an email link shows that it was sent, and the link's address is kept", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedAt(`/w/${PERSONAL.id}`);
      s.resolve(LoadMe, signedOut(KNOWN_WAYS));
      s.type(byRole("textbox", { name: "Email" }), " ada@example.com ");
      s.click(byRole("button", { name: WAYS.email.label }));
      // The link sends the person back to where they were, without the spaces around the address.
      const request = RequestMagicLink.make({
        callbackURL: `/w/${PERSONAL.id}`,
        email: "ada@example.com",
      });
      s.expectExact(request);
      // While the request is out nothing can be asked again.
      s.expect(byRole("button", { name: WAYS.email.label })).toHaveAttribute("disabled");
      s.expect(byRole("button", { name: WAYS.github.label })).toHaveAttribute("disabled");
      s.resolve(request, hostedMessage(HostedMessage.SettledMagicLink({ result: Result.void })));
      s.expect(data("link-sent")).toHaveText(
        "We sent a link to ada@example.com. It works once and expires in five minutes.",
      );
      s.expect(byRole("button", { name: WAYS.email.label })).toHaveAttribute("disabled", false);
      // Another address starts over.
      s.type(byRole("textbox", { name: "Email" }), "grace@example.com");
      s.expect(data("link-sent")).toBeAbsent();
    }),
  ),
);

it.effect("a provider's way sends the person to the address Better Auth gave", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedOut(KNOWN_WAYS));
      s.click(byRole("button", { name: WAYS.github.label }));
      const request = SignInWithProvider.make({ callbackURL: "/", provider: "github" });
      s.expectExact(request);
      s.resolve(
        request,
        hostedMessage(
          HostedMessage.SettledProviderSignIn({
            provider: "github",
            result: Result.succeed("https://github.com/login/oauth/authorize?state=abc"),
          }),
        ),
      );
      // The page is on its way to the provider's, but a browser that brings it back as it was
      // leaves the way free to ask again.
      s.expect(byRole("button", { name: WAYS.github.label })).toHaveAttribute("disabled", false);
      s.resolve(
        LoadUrl.make({ href: "https://github.com/login/oauth/authorize?state=abc" }),
        completed,
      );
    }),
  ),
);

const statuses = Schema.Literals([400, 401, 403, 404, 500, 502]);

it.effect.prop(
  "a provider the server does not have is taken off the screen, and any other refusal keeps it",
  [Provider, statuses],
  ([provider, status]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        s.resolve(LoadMe, signedOut(KNOWN_WAYS));
        s.click(byRole("button", { name: WAYS[provider].label }));
        s.resolve(
          SignInWithProvider.make({ callbackURL: "/", provider }),
          hostedMessage(
            HostedMessage.SettledProviderSignIn({
              provider,
              result: Result.fail(new Refused({ message: "Nope.", status })),
            }),
          ),
        );
        s.expect(byRole("alert")).toHaveText(
          status === 404 ? `${WAYS[provider].name} is not turned on here.` : "Nope.",
        );
        s.expect(data("way", provider)).toHaveCount(status === 404 ? 0 : 1);
        // The ways it did not ask about are still there.
        s.expect(data("way", "email")).toExist();
      }),
    ),
);

it.effect("the email way is taken off the screen when the server does not have it either", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Viewer, viewerProps);
      s.resolve(LoadMe, signedOut(KNOWN_WAYS));
      s.type(byRole("textbox", { name: "Email" }), "ada@example.com");
      s.click(byRole("button", { name: WAYS.email.label }));
      s.resolve(
        RequestMagicLink.make({ callbackURL: "/", email: "ada@example.com" }),
        hostedMessage(
          HostedMessage.SettledMagicLink({
            result: Result.fail(new Refused({ message: "HTTP 404", status: 404 })),
          }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("Email sign-in is not turned on here.");
      s.expect(data("way", "email")).toBeAbsent();
      s.expect(data("way", "github")).toExist();
    }),
  ),
);

it.effect(
  "a signed-out person can open public discovery, and any other address asks them to sign in",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedAt("/explore");
        s.resolve(LoadMe, signedOut(KNOWN_WAYS));
        s.expect(data("screen", "explore")).toExist();
        s.expect(data("sign-in")).toBeAbsent();
        s.expect(data("sign-in-link")).toExist();
        const t = yield* openedAt("/shared");
        t.resolve(LoadMe, signedOut(KNOWN_WAYS));
        t.expect(data("sign-in")).toExist();
        t.expect(data("screen")).toBeAbsent();
      }),
    ),
);

it.effect(
  "a signed-out visitor at a public PRD's address gets the sign-in card and no screen to hide its article",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedAt(`/w/${PERSONAL.id}/d/doc_cccccccccccc-roadmap`);
        s.resolve(LoadMe, signedOut(KNOWN_WAYS));
        s.expect(data("sign-in")).toExist();
        // The server's article hides under an element with this attribute, which every screen has.
        s.expect(attr(SCREEN_ATTRIBUTE)).toBeAbsent();
      }),
    ),
);

const CALLBACK_ERRORS: ReadonlyArray<readonly [error: string, said: RegExp]> = [
  ["INVALID_TOKEN", /link did not work.*works once and expires after five minutes/u],
  ["access_denied", /did not go through \(access_denied\)/u],
  ["cloudflare_other_browser", /Open the link in the browser where you signed in with Cloudflare/u],
];

it.effect.each(CALLBACK_ERRORS)(
  "a sign-in that sent the person back with %s says so above the ways in",
  ([error, said]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* openedAt(`/?error=${error}`);
        s.resolve(LoadMe, signedOut(KNOWN_WAYS));
        s.expect(byRole("alert")).toHaveText(said);
        s.expect(data("way", "email")).toExist();
        // Asking again clears it.
        s.type(byRole("textbox", { name: "Email" }), "ada@example.com");
        s.expect(byRole("alert")).toBeAbsent();
      }),
    ),
);

it.effect(
  "ways in that hold Cloudflare draw its button, which asks Better Auth for Cloudflare",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        s.resolve(LoadMe, signedOut(["cloudflare"]));
        s.expect(data("way", "cloudflare")).toHaveText(WAYS.cloudflare.label);
        s.click(byRole("button", { name: "Continue with Cloudflare" }));
        const request = SignInWithProvider.make({ callbackURL: "/", provider: "cloudflare" });
        s.expectExact(request);
        const href = "https://dash.cloudflare.com/oauth2/auth?state=abc";
        s.resolve(
          request,
          hostedMessage(
            HostedMessage.SettledProviderSignIn({
              provider: "cloudflare",
              result: Result.succeed(href),
            }),
          ),
        );
        s.resolve(LoadUrl.make({ href }), completed);
      }),
    ),
);

it.effect("after a first Cloudflare sign-in the screen says to open the mail in this browser", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* openedAt("/?error=cloudflare_link_sent");
      s.resolve(LoadMe, signedOut(["cloudflare", "email"]));
      s.expect(data("cloudflare-link-sent")).toHaveText(
        /sent a link to the email on your Cloudflare account\. Open it in this browser/u,
      );
      s.expect(byRole("alert")).toBeAbsent();
      s.expect(data("way", "cloudflare")).toExist();
    }),
  ),
);

// A FAILED LOAD

const failures = Schema.Literals([500, 502, 404, 403]);

it.effect.prop(
  "a /api/me that fails, but not with a 401, shows its error and no demo content",
  [failures],
  ([status]) =>
    inHostedBuild(
      Effect.gen(function* () {
        yield* answering("nope", status);
        const loaded = yield* Effect.result(
          fetchIdentity().pipe(Effect.provide(FetchHttpClient.layer)),
        );
        const error = `The workspace did not load: HTTP ${status}`;
        expect(loaded).toEqual(Result.fail(error));
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        s.resolve(LoadMe, settledLoad(loaded));
        s.expect(byRole("alert")).toHaveText(error);
        s.expect(data("sign-in")).toBeAbsent();
        s.expect(data("reader")).toBeAbsent();
        s.expect(byRole("region", { name: "PRD" })).toBeAbsent();
      }),
    ),
);

const signedOutReply = {
  body: '{"code":"unauthenticated","message":"Sign in first."}',
  status: 401,
};

it.effect.prop(
  "a 401 from /api/me is a person who has not signed in, and the screen offers the ways the server reported",
  [offered],
  ([listed]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const ways = Array.dedupe(listed);
        yield* answeringEach({
          "/api/me": signedOutReply,
          "/api/sign-in-ways": { body: encodeWays({ ways }), status: 200 },
        });
        const loaded = yield* Effect.result(
          fetchIdentity().pipe(Effect.provide(FetchHttpClient.layer)),
        );
        expect(loaded).toEqual(Result.succeed(Identity.SignedOut({ ways })));
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        s.resolve(LoadMe, settledLoad(loaded));
        s.expect(data("sign-in")).toExist();
        s.expect(byRole("alert")).toBeAbsent();
        Array.forEach(KNOWN_WAYS, (way) =>
          Array.contains(ways, way)
            ? s.expect(data("way", way)).toExist()
            : s.expect(data("way", way)).toBeAbsent(),
        );
        s.expect(byRole("button")).toHaveCount(Array.length(ways));
      }),
    ),
);

it.effect("ways that cannot be loaded fail the load, and the screen offers none", () =>
  inHostedBuild(
    Effect.forEach(
      [
        { body: "nope", status: 500 },
        { body: "{}", status: 200 },
        { body: '{"ways":["github","twitter"]}', status: 200 },
      ],
      (reply) =>
        Effect.gen(function* () {
          yield* answeringEach({ "/api/me": signedOutReply, "/api/sign-in-ways": reply });
          const loaded = yield* Effect.result(
            fetchIdentity().pipe(Effect.provide(FetchHttpClient.layer)),
          );
          expect(loaded).toEqual(
            Result.fail(
              expect.stringMatching(/^The workspace did not load: (?!The workspace did not load)/u),
            ),
          );
          const s = yield* HtmlScene.make(Viewer, viewerProps);
          s.resolve(LoadMe, settledLoad(loaded));
          s.expect(byRole("alert")).toExist();
          s.expect(data("sign-in")).toBeAbsent();
          s.expect(byRole("button")).toHaveCount(0);
        }),
    ),
  ),
);

// WHAT THE UPDATE IGNORES

const hostedModel = (...messages: ReadonlyArray<Message>) =>
  Array.reduce(messages, init().model, (model, message) => update(model, message).model);

const ignored = (model: Model, message: Message) =>
  expect(update(model, message)).toEqual({ model });

it.effect("the hosted update ignores what the screen it is on cannot have asked", () =>
  inHostedBuild(
    Effect.sync(() => {
      const checking = hostedModel();
      const out = hostedModel(signedOut(KNOWN_WAYS));
      const inside = hostedModel(signedIn(meOf([PERSONAL])));
      const readerMessages = [
        Message.ClickedCondensePrd(),
        Message.ClickedModelsSwitch(),
        Message.HoveredNode({ node: { id: TaskId.make("t1"), kind: "task" } }),
        Message.SettledLoadTrace({ result: Result.fail("nope") }),
      ];
      // Nothing of the reader reaches a hosted screen.
      Array.forEach([checking, out, inside], (model) =>
        Array.forEach(readerMessages, (message) => ignored(model, message)),
      );
      // Before anyone is known, nothing on a signed-in or signed-out screen can have been clicked.
      Array.forEach(
        [
          HostedMessage.ClickedSwitcher(),
          HostedMessage.ClickedWorkspace({ id: PERSONAL.id }),
          HostedMessage.ClickedNewTeamWorkspace(),
          HostedMessage.ClickedSharedWithYou(),
          HostedMessage.SubmittedEmail(),
          HostedMessage.SubmittedWorkspaceName(),
          HostedMessage.ClickedSignInWith({ provider: "github" }),
          HostedMessage.ChangedEmail({ email: "ada@example.com" }),
          HostedMessage.ChangedWorkspaceName({ name: "Acme" }),
          HostedMessage.SettledCreateWorkspace({ result: Result.fail("late") }),
          HostedMessage.SettledMagicLink({ result: Result.void }),
          HostedMessage.SettledProviderSignIn({ provider: "github", result: Result.succeed("/") }),
        ],
        (fact) => ignored(checking, hostedMessage(fact)),
      );
      // A second answer to the first request changes nothing once it was answered.
      Array.forEach([out, inside], (model) => ignored(model, signedIn(meOf([PERSONAL, ACME]))));
      // A signed-out person has no switcher, and a signed-in one no sign-in screen.
      Array.forEach(
        [
          HostedMessage.ClickedSwitcher(),
          HostedMessage.ClickedWorkspace({ id: PERSONAL.id }),
          HostedMessage.ClickedNewTeamWorkspace(),
          HostedMessage.SubmittedWorkspaceName(),
          HostedMessage.ChangedWorkspaceName({ name: "Acme" }),
        ],
        (fact) => ignored(out, hostedMessage(fact)),
      );
      Array.forEach(
        [
          HostedMessage.SubmittedEmail(),
          HostedMessage.ClickedSignInWith({ provider: "google" }),
          HostedMessage.ChangedEmail({ email: "ada@example.com" }),
          HostedMessage.SettledMagicLink({ result: Result.void }),
        ],
        (fact) => ignored(inside, hostedMessage(fact)),
      );
      // A workspace the person does not have, a blank name, a blank address, a way that is off and
      // an answer to a request nobody made all do nothing.
      ignored(inside, hostedMessage(HostedMessage.ClickedWorkspace({ id: "w_zzzzzzzzzzzz" })));
      ignored(inside, hostedMessage(HostedMessage.SubmittedWorkspaceName()));
      ignored(out, hostedMessage(HostedMessage.SubmittedEmail()));
      ignored(
        hostedModel(signedOut(["email"])),
        hostedMessage(HostedMessage.ClickedSignInWith({ provider: "github" })),
      );
      ignored(
        out,
        hostedMessage(
          HostedMessage.SettledProviderSignIn({ provider: "github", result: Result.succeed("/") }),
        ),
      );
    }),
  ),
);

it.effect("a refused workspace name stays in the form, with the reason beside it", () =>
  inHostedBuild(
    Effect.sync(() => {
      const naming = Array.reduce(
        [
          signedIn(meOf([PERSONAL])),
          hostedMessage(HostedMessage.ClickedSwitcher()),
          hostedMessage(HostedMessage.ClickedNewTeamWorkspace()),
          hostedMessage(HostedMessage.ChangedWorkspaceName({ name: " Acme " })),
          hostedMessage(HostedMessage.SubmittedWorkspaceName()),
          hostedMessage(
            HostedMessage.SettledCreateWorkspace({ result: Result.fail("Name already used.") }),
          ),
        ],
        init().model,
        (model, message) => update(model, message).model,
      );
      const account = Option.getOrThrow(naming.maybeHosted).account;
      expect(Account.guards.SignedIn(account) ? account.switcher : undefined).toEqual({
        _tag: "Naming",
        isCreating: false,
        maybeError: Option.some("Name already used."),
        name: " Acme ",
      });
    }),
  ),
);

it.effect(
  "a workspace made while the switcher was shut is still there, and a late refusal changes nothing",
  () =>
    inHostedBuild(
      Effect.sync(() => {
        const asked = Array.reduce(
          [
            signedIn(meOf([PERSONAL])),
            hostedMessage(HostedMessage.ClickedSwitcher()),
            hostedMessage(HostedMessage.ClickedNewTeamWorkspace()),
            hostedMessage(HostedMessage.ChangedWorkspaceName({ name: "Acme" })),
            hostedMessage(HostedMessage.SubmittedWorkspaceName()),
            // The person gives up on the form before the answer comes.
            Message.PressedEscape(),
          ],
          init().model,
          (model, message) => update(model, message).model,
        );
        const created = update(
          asked,
          hostedMessage(
            HostedMessage.SettledCreateWorkspace({ result: Result.succeed(decodeWorkspace(ACME)) }),
          ),
        ).model;
        const account = Option.getOrThrow(created.maybeHosted).account;
        expect(
          Account.guards.SignedIn(account)
            ? [Array.map(account.me.workspaces, ({ name }) => name), account.switcher]
            : undefined,
        ).toEqual([[PERSONAL.name, "Acme"], { _tag: "Closed" }]);
        // A refusal nobody is waiting for is dropped.
        ignored(
          asked,
          hostedMessage(HostedMessage.SettledCreateWorkspace({ result: Result.fail("Too late.") })),
        );
      }),
    ),
);

it.effect(
  "going back to `/` in a window goes to the workspace opened last there, not the personal one",
  () =>
    inHostedBuild(
      Effect.sync(() => {
        const inAcme = Array.reduce(
          [
            signedIn(meOf([PERSONAL, ACME])),
            hostedMessage(HostedMessage.ClickedWorkspace({ id: ACME.id })),
          ],
          init().model,
          (model, message) => update(model, message).model,
        );
        const back = update(
          inAcme,
          Message.ChangedUrl({ url: { hash: "", pathname: "/", search: "" } }),
        );
        expect(
          Option.flatMap(back.model.maybeHosted, ({ maybeRoute }) =>
            Option.map(maybeRoute, pathOfRoute),
          ),
        ).toEqual(Option.some(`/w/${ACME.id}`));
        expect(
          Array.map(
            Option.getOrElse(Option.fromUndefinedOr(back.commands), () => []),
            (command) => [command.name, command.args],
          ),
        ).toEqual([
          ["ReplaceUrl", { path: `/w/${ACME.id}` }],
          ["RememberWorkspace", { id: ACME.id }],
        ]);
      }),
    ),
);

it.effect(
  "a window with the switcher open takes Escape as the way to shut it, and nothing else",
  () =>
    inHostedBuild(
      Effect.sync(() => {
        const inside = hostedModel(signedIn(meOf([PERSONAL])));
        ignored(inside, Message.PressedEscape());
        const opened = update(inside, hostedMessage(HostedMessage.ClickedSwitcher())).model;
        const shut = update(opened, Message.PressedEscape()).model;
        expect(shut).toEqual(inside);
        expect(
          Option.exists(shut.maybeHosted, ({ account }) => Account.guards.SignedIn(account)),
        ).toBe(true);
        expect(Account.guards.SignedIn(Option.getOrThrow(opened.maybeHosted).account)).toBe(true);
      }),
    ),
);

it("a hosted Message in the demo or the local build does nothing", () => {
  const model = init().model;
  expect(model.maybeHosted).toEqual(Option.none());
  expect(update(model, hostedMessage(HostedMessage.ClickedSwitcher()))).toEqual({ model });
});

it("the local build starts with no hosted screens, and the hosted build with nobody known", () => {
  expect(init().model.maybeHosted).toEqual(Option.none());
  expect(init().commands).toEqual([]);
});

it.effect("the hosted build asks who is signed in once, and loads no trace", () =>
  inHostedBuild(
    Effect.sync(() => {
      const started = init();
      expect(
        Option.exists(started.model.maybeHosted, ({ account }) => Account.guards.Checking(account)),
      ).toBe(true);
      expect(
        Array.map(
          Option.getOrElse(Option.fromUndefinedOr(started.commands), () => []),
          (command) => [command.name, command.args],
        ),
      ).toEqual([["LoadMe", {}]]);
    }),
  ),
);
