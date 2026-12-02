import type { CloudflareSignInNotice, Me } from "@prddd/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Match, Option, Result, Schema, String } from "effect";
import { FetchHttpClient } from "effect/http";

import { DocumentsMessage } from "./directory.ts";
import { hostedMessage, type Message } from "../message.ts";
import type { Model } from "../model.ts";
import { LoadUrl, PushUrl, ReplaceUrl } from "../route.ts";
import type { Return } from "../update.ts";
import { UrlRequest, hrefOfUrl } from "../url.ts";
import {
  NOT_FOUND,
  createWorkspace,
  fetchIdentity,
  rememberWorkspace,
  requestMagicLink,
  signInWithProvider,
  type Refused,
} from "./api.ts";
import { billingEntered, billingUpdated } from "./billingUpdate.ts";
import { documentsUpdated, entered } from "./documents.ts";
import { askedBeforeLeaving, editorEntered, editorUpdated } from "./editor.ts";
import { historyEntered, historyUpdated } from "./history.ts";
import { liveEntered, liveUpdated } from "./live.ts";
import { HostedMessage } from "./message.ts";
import {
  Account,
  Identity,
  Provider,
  SignInStatus,
  Switcher,
  WAYS,
  type HostedModel,
  type Way,
} from "./model.ts";
import { discussionFollowed, discussionUpdated } from "./discussionUpdate.ts";
import { docLinksFollowed, docLinksUpdated } from "./docLinksUpdate.ts";
import { isOpenAt } from "./guard.ts";
import { planSourceFollowed, planSourceUpdated } from "./planSource.ts";
import { HostedRoute, pathOfRoute, routeOfUrl, workspaceOf, workspaceRoute } from "./route.ts";
import { settingsEntered, settingsUpdated } from "./settingsUpdate.ts";
import { Dialog, SharingMessage, shutSharing } from "./sharing.ts";
import { sharingUpdated } from "./sharingUpdate.ts";

// COMMANDS

/** Asks `GET /api/me` who is signed in. The hosted build's one load. */
export const LoadMe = Command.make("LoadMe", { args: {} }, () =>
  fetchIdentity().pipe(
    Effect.result,
    Effect.map((result) => hostedMessage(HostedMessage.SettledLoadMe({ result }))),
    Effect.provide(FetchHttpClient.layer),
  ),
);

/** Asks Better Auth where to send the person to sign in with a provider. */
export const SignInWithProvider = Command.make(
  "SignInWithProvider",
  { args: { callbackURL: Schema.String, provider: Provider } },
  ({ callbackURL, provider }) =>
    signInWithProvider(provider, callbackURL).pipe(
      Effect.result,
      Effect.map((result) =>
        hostedMessage(HostedMessage.SettledProviderSignIn({ provider, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks Better Auth to email a sign-in link. */
export const RequestMagicLink = Command.make(
  "RequestMagicLink",
  { args: { callbackURL: Schema.String, email: Schema.String } },
  ({ callbackURL, email }) =>
    requestMagicLink(email, callbackURL).pipe(
      Effect.result,
      Effect.map((result) => hostedMessage(HostedMessage.SettledMagicLink({ result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks `POST /api/workspaces` for a team workspace. */
export const CreateWorkspace = Command.make(
  "CreateWorkspace",
  { args: { name: Schema.String } },
  ({ name }) =>
    createWorkspace(name).pipe(
      Effect.result,
      Effect.map((result) => hostedMessage(HostedMessage.SettledCreateWorkspace({ result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Keeps the workspace a person opened, for the redirect from `/`. */
export const RememberWorkspace = Command.make(
  "RememberWorkspace",
  { args: { id: Schema.String } },
  ({ id }) =>
    rememberWorkspace(id).pipe(
      Effect.as(hostedMessage(HostedMessage.CompletedRememberWorkspace())),
    ),
);

// THE MODEL

const withHosted = (model: Model, hosted: HostedModel): Model =>
  UiStruct.evolve(model, { maybeHosted: () => Option.some(hosted) });

const withAccount = (model: Model, hosted: HostedModel, account: Account): Model =>
  withHosted(model, UiStruct.evolve(hosted, { account: () => account }));

/**
 * Runs `step` for an account in state `tag`; in any other state the Message is a late answer or a
 * click on something no longer drawn, and the Model stays as it is.
 */
const inAccount = <Tag extends Account["_tag"]>(
  model: Model,
  hosted: HostedModel,
  tag: Tag,
  step: (account: (typeof Account.cases)[Tag]["Type"]) => Return,
): Return => (Account.is(tag)(hosted.account) ? step(hosted.account) : { model });

/** The screen's address, for the page a sign-in sends the person back to. */
const callbackOf = (hosted: HostedModel): string =>
  Option.match(hosted.maybeRoute, { onNone: () => "/", onSome: pathOfRoute });

// THE ADDRESS

/**
 * The workspace `/` goes to for a signed-in person: the one they last opened, if they still belong
 * to it, else their personal workspace, else the first they have.
 */
const homeOf = (me: Me, maybeLast: Option.Option<string>): Option.Option<string> =>
  Option.orElse(
    Option.filter(maybeLast, (id) => Array.some(me.workspaces, (workspace) => workspace.id === id)),
    () =>
      Option.map(
        Option.orElse(
          Array.findFirst(me.workspaces, (workspace) => workspace.kind === "personal"),
          () => Array.head(me.workspaces),
        ),
        (workspace) => workspace.id,
      ),
  );

/**
 * The one team workspace a person with no last workspace may land on instead of their personal
 * one, once that one's list shows no PRD. None when they have a last workspace, or belong to no
 * team workspace or to several.
 */
const loneTeamOf = (me: Me, maybeLast: Option.Option<string>): Option.Option<string> =>
  Option.isNone(
    Option.filter(maybeLast, (id) => Array.some(me.workspaces, (workspace) => workspace.id === id)),
  )
    ? Array.matchLeft(
        Array.filter(me.workspaces, (workspace) => workspace.kind === "team"),
        {
          onEmpty: () => Option.none(),
          onNonEmpty: (team, others) =>
            Array.isArrayEmpty(others) ? Option.some(team.id) : Option.none(),
        },
      )
    : Option.none();

/** Whether `id` is one of the person's personal workspaces. */
const isPersonal = (me: Me, id: string): boolean =>
  Array.some(me.workspaces, (workspace) => workspace.id === id && workspace.kind === "personal");

/** How the browser's history records a route: a new entry, the current entry changed, or not at all. */
type Write = "none" | "push" | "replace";

const writeOf = (write: Write, path: string) =>
  Match.value(write).pipe(
    Match.when("push", () => [PushUrl.make({ path })]),
    Match.when("replace", () => [ReplaceUrl.make({ path })]),
    Match.when("none", () => []),
    Match.exhaustive,
  );

/**
 * Opens `wanted`, written to the history as `write` says. A signed-in person's `/` goes on to their
 * home workspace, replacing itself, and the switcher shuts. A route the history already shows is
 * not pushed again.
 */
const opened = (
  model: Model,
  hosted: HostedModel,
  wanted: Option.Option<HostedRoute>,
  write: Write,
): Return => {
  // A draft with unsaved text is asked about before its screen is left (`editor.ts`).
  const maybeAsked = askedBeforeLeaving(model, hosted, wanted, write === "none");
  if (Option.isSome(maybeAsked)) {
    return maybeAsked.value;
  }
  const redirect = Option.flatMap(
    Option.liftPredicate(hosted.account, Account.guards.SignedIn),
    ({ me }) =>
      Option.filter(homeOf(me, hosted.maybeLast), () =>
        Option.exists(wanted, HostedRoute.guards.Home),
      ),
  );
  const route = Option.match(redirect, {
    onNone: () => wanted,
    onSome: (id) => Option.some(workspaceRoute(id)),
  });
  const isShown = Option.exists(hosted.maybeRoute, (current) =>
    Option.exists(route, (next) => pathOfRoute(current) === pathOfRoute(next)),
  );
  const how: Write = Option.isSome(redirect) ? "replace" : isShown ? "none" : write;
  // The switcher shuts, and a sign-in screen drawn in place of a screen gives it back.
  const account = Account.match(hosted.account, {
    Checking: (checking) => checking,
    Failed: (failed) => failed,
    SignedIn: ({ me }) => Account.SignedIn({ me, switcher: Switcher.Closed() }),
    SignedOut: (out) => (isShown ? out : UiStruct.evolve(out, { isSigningIn: () => false })),
  });
  // The workspace a signed-in person opens is the one `/` goes back to, however they got there.
  // Except a `/` that lands on a personal workspace which may be empty, while the person has one
  // team workspace: it is left unremembered until the list shows where they go (`landed`).
  const remembered = Option.filter(
    Option.flatMap(route, workspaceOf),
    (id) =>
      Account.guards.SignedIn(account) &&
      Array.some(account.me.workspaces, (workspace) => workspace.id === id) &&
      !(
        Option.isSome(redirect) &&
        isPersonal(account.me, id) &&
        Option.isSome(loneTeamOf(account.me, hosted.maybeLast))
      ),
  );
  // The list or the PRD the route names is asked for here (`documents.ts`).
  const loading = entered(hosted.documents, account, route, isShown);
  // So are the settings screens and the invitation page (`settingsUpdate.ts`).
  const settling = settingsEntered(hosted.settings, account, route, isShown);
  // And the billing page (`billingUpdate.ts`).
  const billed = billingEntered(hosted.billing, account, route, isShown);
  // The markdown editor is loaded, or closed, by the route in the same way.
  const editing = editorEntered(hosted.editor, account, route, isShown);
  // So is a PRD's revision history.
  const browsing = historyEntered(hosted.history, account, route, isShown);
  return {
    commands: Array.flatten([
      Option.match(route, { onNone: () => [], onSome: (r) => writeOf(how, pathOfRoute(r)) }),
      Array.map(Option.toArray(remembered), (id) => RememberWorkspace.make({ id })),
      loading.commands,
      settling.commands,
      billed.commands,
      editing.commands,
      browsing.commands,
    ]),
    model: withHosted(
      model,
      UiStruct.evolve(hosted, {
        account: () => account,
        billing: () => billed.billing,
        documents: () => loading.documents,
        editor: () => editing.editor,
        history: () => browsing.history,
        live: (live) => liveEntered(live, route),
        maybeLast: (last) => Option.orElse(remembered, () => last),
        maybeRoute: () => route,
        settings: () => settling.settings,
        // A dialog belongs to the PRD it was opened on: another address shuts it.
        sharing: (sharing) => (isShown ? sharing : shutSharing(sharing)),
      }),
    ),
  };
};

/**
 * The list of the personal workspace `/` landed on arrived, for a person with no last workspace
 * and one team workspace. With no PRD in it they go on to the team workspace, replacing the
 * address; with PRDs it stays their home and is remembered now. None for any other answer.
 */
const landed = (
  model: Model,
  hosted: HostedModel,
  message: DocumentsMessage,
): Option.Option<Return> => {
  if (!DocumentsMessage.guards.SettledLoadWorkspace(message) || message.filter !== "") {
    return Option.none();
  }
  const { result, workspace } = message;
  const maybeTeam = Option.flatMap(
    Option.liftPredicate(hosted.account, Account.guards.SignedIn),
    ({ me }) => (isPersonal(me, workspace) ? loneTeamOf(me, hosted.maybeLast) : Option.none()),
  );
  const isHere = Option.exists(
    hosted.maybeRoute,
    (route) => HostedRoute.guards.Workspace(route) && route.params.workspace === workspace,
  );
  return isHere && Result.isSuccess(result)
    ? Option.map(maybeTeam, (team) =>
        Array.isReadonlyArrayEmpty(result.success.documents)
          ? opened(model, hosted, Option.some(workspaceRoute(team)), "replace")
          : listedAndRemembered(model, hosted, message, workspace),
      )
    : Option.none();
};

/** The list is shown as it arrived, and the workspace it is of becomes the one `/` goes back to. */
const listedAndRemembered = (
  model: Model,
  hosted: HostedModel,
  message: DocumentsMessage,
  workspace: string,
): Return => {
  const remembered = UiStruct.evolve(hosted, { maybeLast: () => Option.some(workspace) });
  const listed = documentsUpdated(
    withHosted(model, remembered),
    remembered,
    message,
    (next, nextHosted, route) => opened(next, nextHosted, Option.some(route), "push"),
  );
  return {
    ...listed,
    commands: Array.prepend(
      Option.getOrElse(Option.fromUndefinedOr(listed.commands), () => []),
      RememberWorkspace.make({ id: workspace }),
    ),
  };
};

/** Back or Forward moved the address: the screen it names, written nowhere. */
const addressChanged = (
  model: Model,
  hosted: HostedModel,
  maybeRoute: Option.Option<HostedRoute>,
): Return => opened(model, hosted, maybeRoute, "none");

/**
 * A click on an anchor. An address the build has a screen for opens in place; any other, and any
 * address elsewhere, goes where the browser would take it.
 */
const linkClicked = (model: Model, hosted: HostedModel, request: UrlRequest): Return =>
  UrlRequest.match(request, {
    External: ({ href }) => ({ commands: [LoadUrl.make({ href })], model }),
    Internal: ({ url }) =>
      Option.match(routeOfUrl(url), {
        onNone: () => ({ commands: [LoadUrl.make({ href: hrefOfUrl(url) })], model }),
        onSome: (route) => opened(model, hosted, Option.some(route), "push"),
      }),
  });

/** Escape shuts the switcher, which nothing else on a hosted screen listens for. */
const escapePressed = (model: Model, hosted: HostedModel): Return =>
  inAccount(model, hosted, "SignedIn", ({ me, switcher }) => ({
    model: Switcher.guards.Closed(switcher)
      ? model
      : withAccount(model, hosted, Account.SignedIn({ me, switcher: Switcher.Closed() })),
  }));

// SIGNING IN

/**
 * What a sign-in that sent the person back unsigned says. Better Auth reports `INVALID_TOKEN` for
 * an email link that was used or has expired (it works once, for five minutes).
 */
const callbackNoticeOf = (error: string): string =>
  error === "INVALID_TOKEN"
    ? "That link did not work. An email link works once and expires after five minutes. Ask for a new one."
    : `Signing in did not go through (${error}).`;

const CLOUDFLARE_LINK_SENT: CloudflareSignInNotice = "cloudflare_link_sent";
const CLOUDFLARE_OTHER_BROWSER: CloudflareSignInNotice = "cloudflare_other_browser";

/**
 * What the sign-in screen says for the error a sign-in sent the person back with. A first Cloudflare
 * sign-in mailed a link to confirm its email, and that link only works in the browser that signed in.
 */
const callbackStatusOf = (error: string): SignInStatus =>
  Match.value(error).pipe(
    Match.when(CLOUDFLARE_LINK_SENT, () => SignInStatus.Confirming()),
    Match.when(CLOUDFLARE_OTHER_BROWSER, () =>
      SignInStatus.Refused({
        message:
          "Open the link in the browser where you signed in with Cloudflare. It signs no one in anywhere else.",
      }),
    ),
    Match.orElse(() => SignInStatus.Refused({ message: callbackNoticeOf(error) })),
  );

/** What a refused sign-in leaves on the screen: a way the server does not have is taken off it. */
const refusedWith = (model: Model, hosted: HostedModel, way: Way, refused: Refused): Return =>
  inAccount(model, hosted, "SignedOut", (account) => ({
    model: withAccount(
      model,
      hosted,
      refused.status === NOT_FOUND
        ? UiStruct.evolve(account, {
            status: () =>
              SignInStatus.Refused({ message: `${WAYS[way].name} is not turned on here.` }),
            ways: (ways) => Array.filter(ways, (offered) => offered !== way),
          })
        : UiStruct.evolve(account, {
            status: () => SignInStatus.Refused({ message: refused.message }),
          }),
    ),
  }));

/** Starts a request the sign-in screen made: `step` asks for it once a way is offered and none is under way. */
const signInAsked = (
  model: Model,
  hosted: HostedModel,
  way: Way,
  command: (callbackURL: string) => NonNullable<Return["commands"]>[number],
): Return =>
  inAccount(model, hosted, "SignedOut", (account) =>
    Array.contains(account.ways, way) && !SignInStatus.guards.Asking(account.status)
      ? {
          commands: [command(callbackOf(hosted))],
          model: withAccount(
            model,
            hosted,
            UiStruct.evolve(account, { status: () => SignInStatus.Asking() }),
          ),
        }
      : { model },
  );

// THE SWITCHER

/** The Model for a switcher in `switcher`; ignored unless the account is signed in. */
const inSwitcher = (
  model: Model,
  hosted: HostedModel,
  step: (me: Me, switcher: Switcher) => Return,
): Return => inAccount(model, hosted, "SignedIn", ({ me, switcher }) => step(me, switcher));

const switcherSet = (model: Model, hosted: HostedModel, me: Me, switcher: Switcher): Return => ({
  model: withAccount(model, hosted, Account.SignedIn({ me, switcher })),
});

// THE MESSAGES

const factUpdated = (model: Model, hosted: HostedModel, fact: HostedMessage): Return =>
  HostedMessage.match(fact, {
    ClickedBackFromSignIn: () =>
      inAccount(model, hosted, "SignedOut", (account) => ({
        model: withAccount(model, hosted, UiStruct.evolve(account, { isSigningIn: () => false })),
      })),
    ClickedSignIn: () =>
      inAccount(model, hosted, "SignedOut", (account) =>
        isOpenAt(hosted.maybeRoute, account)
          ? {
              model: withAccount(
                model,
                hosted,
                UiStruct.evolve(account, { isSigningIn: () => true }),
              ),
            }
          : { model },
      ),
    ChangedEmail: ({ email }) =>
      inAccount(model, hosted, "SignedOut", (account) => ({
        model: withAccount(
          model,
          hosted,
          UiStruct.evolve(account, {
            email: () => email,
            status: (status) => (SignInStatus.guards.Asking(status) ? status : SignInStatus.Idle()),
          }),
        ),
      })),
    Documents: ({ message }) =>
      Option.getOrElse(landed(model, hosted, message), () =>
        documentsUpdated(model, hosted, message, (next, nextHosted, route) =>
          opened(next, nextHosted, Option.some(route), "push"),
        ),
      ),
    Discussion: ({ message }) => discussionUpdated(model, hosted, message),
    DocLinks: ({ message }) => docLinksUpdated(model, hosted, message),
    PlanSource: ({ message }) => planSourceUpdated(model, hosted, message),
    Settings: ({ message }) => settingsUpdated(model, hosted, message),
    Billing: ({ message }) => billingUpdated(model, hosted, message),
    Sharing: ({ message }) => sharingUpdated(model, hosted, message),
    Editor: ({ message }) =>
      editorUpdated(model, hosted, message, (next, nextHosted, route, isAddressMoved) =>
        opened(next, nextHosted, Option.some(route), isAddressMoved ? "none" : "push"),
      ),
    History: ({ message }) =>
      historyUpdated(model, hosted, message, (next, nextHosted, route) =>
        opened(next, nextHosted, Option.some(route), "push"),
      ),
    Live: ({ message }) => liveUpdated(model, hosted, message),
    ChangedWorkspaceName: ({ name }) =>
      inSwitcher(model, hosted, (me, switcher) =>
        Switcher.guards.Naming(switcher) && !switcher.isCreating
          ? switcherSet(
              model,
              hosted,
              me,
              Switcher.Naming({ isCreating: false, maybeError: Option.none(), name }),
            )
          : { model },
      ),
    ClickedCancelNewWorkspace: () =>
      inSwitcher(model, hosted, (me, switcher) =>
        Switcher.guards.Naming(switcher) && !switcher.isCreating
          ? switcherSet(model, hosted, me, Switcher.Listing())
          : { model },
      ),
    ClickedNewTeamWorkspace: () =>
      inSwitcher(model, hosted, (me, switcher) =>
        Switcher.guards.Listing(switcher)
          ? switcherSet(
              model,
              hosted,
              me,
              Switcher.Naming({ isCreating: false, maybeError: Option.none(), name: "" }),
            )
          : { model },
      ),
    ClickedSharedWithYou: () =>
      inAccount(model, hosted, "SignedIn", () =>
        opened(model, hosted, Option.some(HostedRoute.Shared()), "push"),
      ),
    ClickedSignInWith: ({ provider }) =>
      signInAsked(model, hosted, provider, (callbackURL) =>
        SignInWithProvider.make({ callbackURL, provider }),
      ),
    ClickedSwitcher: () =>
      inSwitcher(model, hosted, (me, switcher) =>
        switcherSet(
          model,
          hosted,
          me,
          Switcher.guards.Closed(switcher) ? Switcher.Listing() : Switcher.Closed(),
        ),
      ),
    ClickedWorkspace: ({ id }) =>
      inSwitcher(model, hosted, (me) =>
        Array.some(me.workspaces, (workspace) => workspace.id === id)
          ? opened(model, hosted, Option.some(workspaceRoute(id)), "push")
          : { model },
      ),
    CompletedRememberWorkspace: () => ({ model }),
    // The workspace is made whatever the switcher shows by then: a person who shut it, or chose
    // another workspace, while the request was out still has it. The form only changes if it is
    // the one that asked.
    SettledCreateWorkspace: ({ result }) =>
      inSwitcher(model, hosted, (me, switcher) => {
        const maybeAsking = Option.filter(
          Option.liftPredicate(switcher, Switcher.guards.Naming),
          ({ isCreating }) => isCreating,
        );
        return Result.match(result, {
          onFailure: (message) =>
            Option.match(maybeAsking, {
              onNone: () => ({ model }),
              onSome: ({ name }) =>
                switcherSet(
                  model,
                  hosted,
                  me,
                  Switcher.Naming({ isCreating: false, maybeError: Option.some(message), name }),
                ),
            }),
          onSuccess: (workspace) =>
            switcherSet(
              model,
              hosted,
              UiStruct.evolve(me, { workspaces: Array.append(workspace) }),
              Option.isSome(maybeAsking) ? Switcher.Listing() : switcher,
            ),
        });
      }),
    SettledLoadMe: ({ result }) =>
      inAccount(model, hosted, "Checking", () =>
        Result.match(result, {
          onFailure: (error) => ({
            model: withAccount(model, hosted, Account.Failed({ error })),
          }),
          onSuccess: (identity) =>
            Identity.match(identity, {
              SignedIn: ({ maybeLast, me }) =>
                opened(
                  model,
                  UiStruct.evolve(hosted, {
                    account: () => Account.SignedIn({ me, switcher: Switcher.Closed() }),
                    maybeLast: () => maybeLast,
                  }),
                  hosted.maybeRoute,
                  "none",
                ),
              // A sign-in that sent the person back unsigned says why in the address.
              // What the address names is opened as it is: a public PRD asks for its text with no session.
              SignedOut: ({ ways }) =>
                opened(
                  model,
                  UiStruct.evolve(hosted, {
                    account: () =>
                      Account.SignedOut({
                        email: "",
                        // A sign-in that failed shows its reason on the sign-in screen, even at an address anyone may open.
                        isSigningIn: Option.isSome(hosted.maybeCallbackError),
                        status: Option.match(hosted.maybeCallbackError, {
                          onNone: () => SignInStatus.Idle(),
                          onSome: callbackStatusOf,
                        }),
                        ways,
                      }),
                  }),
                  hosted.maybeRoute,
                  "none",
                ),
            }),
        }),
      ),
    SettledMagicLink: ({ result }) =>
      inAccount(model, hosted, "SignedOut", (account) =>
        SignInStatus.guards.Asking(account.status)
          ? Result.match(result, {
              onFailure: (refused) => refusedWith(model, hosted, "email", refused),
              onSuccess: () => ({
                model: withAccount(
                  model,
                  hosted,
                  UiStruct.evolve(account, {
                    status: () => SignInStatus.Sent({ email: String.trim(account.email) }),
                  }),
                ),
              }),
            })
          : { model },
      ),
    SettledProviderSignIn: ({ provider, result }) =>
      inAccount(model, hosted, "SignedOut", (account) =>
        SignInStatus.guards.Asking(account.status)
          ? Result.match(result, {
              onFailure: (refused) => refusedWith(model, hosted, provider, refused),
              // The page leaves for the provider's. If the browser brings it back as it was, the
              // person can ask again, so the way is not left waiting.
              onSuccess: (href) => ({
                commands: [LoadUrl.make({ href })],
                model: withAccount(
                  model,
                  hosted,
                  UiStruct.evolve(account, { status: () => SignInStatus.Idle() }),
                ),
              }),
            })
          : { model },
      ),
    SubmittedEmail: () =>
      inAccount(model, hosted, "SignedOut", ({ email }) =>
        String.isNonEmpty(String.trim(email))
          ? signInAsked(model, hosted, "email", (callbackURL) =>
              RequestMagicLink.make({ callbackURL, email: String.trim(email) }),
            )
          : { model },
      ),
    SubmittedWorkspaceName: () =>
      inSwitcher(model, hosted, (me, switcher) =>
        Switcher.guards.Naming(switcher) &&
        !switcher.isCreating &&
        String.isNonEmpty(String.trim(switcher.name))
          ? {
              commands: [CreateWorkspace.make({ name: String.trim(switcher.name) })],
              model: withAccount(
                model,
                hosted,
                Account.SignedIn({
                  me,
                  switcher: Switcher.Naming({
                    isCreating: true,
                    maybeError: Option.none(),
                    name: switcher.name,
                  }),
                }),
              ),
            }
          : { model },
      ),
  });

/**
 * What a Message does on the hosted build. The reader's Messages do nothing here: the hosted build
 * has no plan to read until a document is open, so a stale one (a hover, a pin, a trace that
 * settles) is ignored rather than drawn on a screen that has no reader.
 */
export const hostedUpdate = (model: Model, hosted: HostedModel, message: Message): Return =>
  discussionFollowed(docLinksFollowed(planSourceFollowed(hostedStep(model, hosted, message))));

const hostedStep = (model: Model, hosted: HostedModel, message: Message): Return =>
  Match.value(message).pipe(
    Match.tag("Hosted", ({ message: fact }) => factUpdated(model, hosted, fact)),
    Match.tag("ChangedUrl", ({ url }) => addressChanged(model, hosted, routeOfUrl(url))),
    Match.tag("ClickedLink", ({ request }) => linkClicked(model, hosted, request)),
    // Escape shuts the sharing dialog while it is open, and the switcher otherwise.
    Match.tag("PressedEscape", () =>
      Dialog.guards.Closed(hosted.sharing.dialog)
        ? escapePressed(model, hosted)
        : sharingUpdated(model, hosted, SharingMessage.ClickedClose()),
    ),
    Match.orElse(() => ({ model })),
  );
