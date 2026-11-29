import { it } from "@effect/vitest";
import { HtmlScene } from "@effect/ui/html/testing";
import { Array, Effect, Option, Result, Schema, String } from "effect";
import { expect } from "vitest";

import { Viewer } from "../../src/app.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { AgentForm, SettingsMessage, type Fleet } from "../../src/hosted/settings.ts";
import { connectCommandOf, shellQuoted } from "../../src/hosted/view/agentsView.ts";
import {
  CreateAgent,
  LoadAgents,
  LoadMembers,
  RevokeAgent,
  settingsMessage,
} from "../../src/hosted/settingsUpdate.ts";
import { LoadMe, RememberWorkspace } from "../../src/hosted/update.ts";
import { init } from "../../src/init.ts";
import { Message, hostedMessage } from "../../src/message.ts";
import { PushUrl } from "../../src/route.ts";
import { update } from "../../src/update.ts";
import { UrlRequest, urlFromString } from "../../src/url.ts";
import { byRole, data, notContaining, sent, type ViewerSteps } from "../fixtures.ts";
import {
  ACME_ADMIN,
  ACME_MEMBER,
  ADA,
  MIA,
  agentOf,
  agentsLoaded,
  membersLoaded,
  refusal,
  rosterOf,
} from "./settingsSupport.ts";
import { ACME, PERSONAL, documentOf, inHostedBuild, meOf, signedIn } from "./support.ts";

const completed = Message.CompletedNavigation();

const AGENTS_PATH = `/settings/w/${ACME.id}/agents`;
const MEMBERS_PATH = `/settings/w/${ACME.id}/members`;

const ROADMAP = documentOf("doc_cccccccccccc", "Roadmap", ACME.id);
const BILLING = documentOf("doc_dddddddddddd", "Billing", ACME.id);

const TOKEN = "cagt_eeeeeeeeeeee_Zm9vYmFyYmF6cXV4";

/** The browser stored the workspace a person opened. */
const remembered = (id: string) => (s: ViewerSteps) =>
  s.resolve(
    RememberWorkspace.make({ id }),
    hostedMessage(HostedMessage.CompletedRememberWorkspace()),
  );

/** A click on an anchor of the page, as the address subscription sends it. */
const followed = (path: string) =>
  sent(
    Message.ClickedLink({
      request: UrlRequest.Internal({ url: { hash: "", pathname: path, search: "" } }),
    }),
  );

const fleetOf = (agents: Fleet["agents"]): Fleet => ({
  agents,
  documents: [ROADMAP, BILLING],
  documentsError: Option.none(),
  members: [ADA, MIA],
});

/** Ada, in Acme with `workspace`'s role, opens the Agents page, which answers with `fleet`. */
const atAgents = (workspace: typeof ACME_ADMIN, fleet: Fleet) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Viewer, {
      maybeUrl: urlFromString(`https://cairn.test${AGENTS_PATH}`),
    });
    s.resolve(LoadMe, signedIn(meOf([PERSONAL, workspace])));
    s.pipe(remembered(ACME.id));
    s.resolve(
      LoadAgents.make({ workspace: ACME.id }),
      agentsLoaded(ACME.id, Result.succeed(fleet)),
    );
    return s;
  });

const builder = agentOf("agt_eeeeeeeeeeee", "builder", "u_ada", [ROADMAP.id], ["read", "progress"]);

const createdSettled = (agent: typeof builder, token: string, submission = 1) =>
  settingsMessage(
    SettingsMessage.SettledCreateAgent({
      result: Result.succeed({ agent, token }),
      submission,
      workspace: ACME.id,
    }),
  );

const CREATE_BUILDER = CreateAgent.make({
  actions: ["read", "progress"],
  documents: [ROADMAP.id],
  name: "builder",
  submission: 1,
  workspace: ACME.id,
});

// CREATING AN AGENT

it.effect(
  "a new agent's token is shown once, with the connect instructions and the note on gates, and is gone after the page is left",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atAgents(ACME_ADMIN, fleetOf([]));
        s.expect(data("no-agents")).toExist();
        s.click(byRole("button", { name: "New agent" }));
        s.type(byRole("textbox", { name: "Agent name" }), " builder ");
        s.click(byRole("checkbox", { name: "Roadmap" }));
        s.click(byRole("checkbox", { name: "Post progress" }));
        s.click(byRole("button", { name: "Create agent" }));
        s.expectExact(CREATE_BUILDER);
        s.expect(byRole("textbox", { name: "Agent name" })).toBeDisabled();
        s.resolve(CREATE_BUILDER, createdSettled(builder, TOKEN));

        s.expect(data("agent-token")).toHaveText(TOKEN);
        s.expect(data("gates-note")).toHaveText("Agents cannot approve gates.");
        s.expect(data("agent-command")).toHaveText(
          "cairn connect agent builder --actions progress",
        );
        s.expect(data("new-agent")).toBeAbsent();
        s.expect(data("agent", builder.id)).toHaveText(/builder/u);
        s.resolve(
          LoadAgents.make({ workspace: ACME.id }),
          agentsLoaded(ACME.id, Result.succeed(fleetOf([builder]))),
        );
        // The refreshed list does not take the token away: the person has not left.
        s.expect(data("agent-token")).toHaveText(TOKEN);

        // Another settings page: the token is nowhere on it.
        s.pipe(followed(MEMBERS_PATH));
        s.resolve(PushUrl.make({ path: MEMBERS_PATH }), completed);
        s.pipe(remembered(ACME.id));
        s.resolve(
          LoadMembers.make({ isManager: true, workspace: ACME.id }),
          membersLoaded(ACME.id, Result.succeed(rosterOf([ADA, MIA]))),
        );
        s.expect(data("screen", "members")).toHaveText(notContaining(TOKEN));

        // And back: the agent is listed, the token is not.
        s.pipe(followed(AGENTS_PATH));
        s.resolve(PushUrl.make({ path: AGENTS_PATH }), completed);
        s.pipe(remembered(ACME.id));
        s.resolve(
          LoadAgents.make({ workspace: ACME.id }),
          agentsLoaded(ACME.id, Result.succeed(fleetOf([builder]))),
        );
        s.expect(data("agent", builder.id)).toHaveText(/builder/u);
        s.expect(data("agent-token")).toBeAbsent();
        s.expect(data("agent-token-panel")).toBeAbsent();
        s.expect(data("screen", "agents")).toHaveText(notContaining(TOKEN));
        s.expect(byRole("button", { name: "New agent" })).toExist();
      }),
    ),
);

it.effect("Done closes the token, and the form can be opened again from nothing", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atAgents(ACME_ADMIN, fleetOf([]));
      s.click(byRole("button", { name: "New agent" }));
      s.type(byRole("textbox", { name: "Agent name" }), "builder");
      s.click(byRole("checkbox", { name: "Roadmap" }));
      s.click(byRole("checkbox", { name: "Post progress" }));
      s.click(byRole("button", { name: "Create agent" }));
      s.resolve(CREATE_BUILDER, createdSettled(builder, TOKEN));
      s.resolve(
        LoadAgents.make({ workspace: ACME.id }),
        agentsLoaded(ACME.id, Result.succeed(fleetOf([builder]))),
      );
      s.click(byRole("button", { name: "Done" }));
      s.expect(data("agent-token")).toBeAbsent();
      s.expect(data("screen", "agents")).toHaveText(notContaining(TOKEN));
      s.click(byRole("button", { name: "New agent" }));
      s.expect(byRole("textbox", { name: "Agent name" })).toHaveValue("");
      s.expect(byRole("checkbox", { name: "Roadmap" })).toBeChecked(false);
      s.expect(byRole("checkbox", { name: "Read" })).toBeChecked(true);
    }),
  ),
);

it.effect("a creation the API refuses keeps the form and says why in the API's words", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atAgents(ACME_ADMIN, fleetOf([]));
      s.click(byRole("button", { name: "New agent" }));
      s.type(byRole("textbox", { name: "Agent name" }), "builder");
      s.click(byRole("checkbox", { name: "Roadmap" }));
      s.click(byRole("checkbox", { name: "Post progress" }));
      s.click(byRole("button", { name: "Create agent" }));
      s.resolve(
        CREATE_BUILDER,
        settingsMessage(
          SettingsMessage.SettledCreateAgent({
            result: Result.fail(refusal("You cannot give an agent more than you have.")),
            submission: 1,
            workspace: ACME.id,
          }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("You cannot give an agent more than you have.");
      s.expect(byRole("textbox", { name: "Agent name" })).toHaveValue("builder");
      s.expect(byRole("checkbox", { name: "Roadmap" })).toBeChecked(true);
      s.expect(data("agent-token")).toBeAbsent();
      s.click(byRole("button", { name: "Cancel" }));
      s.expect(data("new-agent")).toBeAbsent();
    }),
  ),
);

it.effect.prop(
  "Create agent is offered only with a name, a PRD and an action",
  [Schema.String],
  ([name]) =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atAgents(ACME_ADMIN, fleetOf([]));
        s.click(byRole("button", { name: "New agent" }));
        s.type(byRole("textbox", { name: "Agent name" }), name);
        const isBlank = String.isEmpty(String.trim(name));
        // No PRD yet.
        s.expect(byRole("button", { name: "Create agent" })).toBeDisabled();
        s.click(byRole("checkbox", { name: "Roadmap" }));
        s.expect(byRole("button", { name: "Create agent" })).toBeDisabled(isBlank);
        // No action: the one it starts with is unchecked.
        s.click(byRole("checkbox", { name: "Read" }));
        s.expect(byRole("button", { name: "Create agent" })).toBeDisabled();
        s.click(byRole("checkbox", { name: "Comment" }));
        s.expect(byRole("button", { name: "Create agent" })).toBeDisabled(isBlank);
      }),
    ),
);

// THE LIST

it.effect(
  "each agent shows who it acts for, its scope, its last use and Revoke; an owner sees every agent",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const used = agentOf(
          "agt_ffffffffffff",
          "scribe",
          "u_mia",
          [ROADMAP.id, BILLING.id],
          ["comment"],
          {
            lastUsedAt: "2026-11-05T10:00:00.000Z",
          },
        );
        const s = yield* atAgents(ACME_ADMIN, fleetOf([builder, used]));
        s.expect(data("agent", builder.id)).toHaveText(/builder/u);
        s.expect(data("agent", builder.id)).toHaveText(/Acts for you/u);
        s.expect(data("agent", builder.id)).toHaveText(/Roadmap: read, post progress/u);
        s.expect(data("agent", builder.id)).toHaveText(/Never used/u);
        s.expect(data("agent", used.id)).toHaveText(/Acts for Mia/u);
        s.expect(data("agent", used.id)).toHaveText(/Roadmap, Billing: comment/u);
        s.expect(data("agent", used.id)).toHaveText(/Last used 2026-11-05/u);
        s.expect(byRole("button", { name: "Revoke builder" })).toExist();
        s.expect(byRole("button", { name: "Revoke scribe" })).toExist();
      }),
    ),
);

it.effect("a member is offered Revoke on their own agents only", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const others = agentOf("agt_ffffffffffff", "scribe", "u_mia", [ROADMAP.id], ["read"]);
      const s = yield* atAgents(ACME_MEMBER, fleetOf([builder, others]));
      s.expect(byRole("button", { name: "Revoke builder" })).toExist();
      s.expect(byRole("button", { name: "Revoke scribe" })).toBeAbsent();
    }),
  ),
);

it.effect(
  "Revoke asks the API, shows that it is working, and the list then shows the agent revoked",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atAgents(ACME_ADMIN, fleetOf([builder]));
        s.click(byRole("button", { name: "Revoke builder" }));
        s.expectExact(RevokeAgent.make({ id: builder.id, workspace: ACME.id }));
        s.expect(data("working")).toHaveText("Revoking the agent...");
        s.expect(byRole("button", { name: "Revoke builder" })).toBeDisabled();
        s.resolve(
          RevokeAgent.make({ id: builder.id, workspace: ACME.id }),
          settingsMessage(
            SettingsMessage.SettledRevokeAgent({ result: Result.void, workspace: ACME.id }),
          ),
        );
        const revoked = agentOf(
          builder.id,
          "builder",
          "u_ada",
          [ROADMAP.id],
          ["read", "progress"],
          {
            revokedAt: "2026-11-06T10:00:00.000Z",
          },
        );
        s.resolve(
          LoadAgents.make({ workspace: ACME.id }),
          agentsLoaded(ACME.id, Result.succeed(fleetOf([revoked]))),
        );
        s.expect(data("working")).toBeAbsent();
        s.expect(data("agent-revoked")).toHaveText("Revoked");
        s.expect(byRole("button", { name: "Revoke builder" })).toBeAbsent();
      }),
    ),
);

it.effect("a refused revocation says why and Dismiss clears it", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atAgents(ACME_ADMIN, fleetOf([builder]));
      s.click(byRole("button", { name: "Revoke builder" }));
      s.resolve(
        RevokeAgent.make({ id: builder.id, workspace: ACME.id }),
        settingsMessage(
          SettingsMessage.SettledRevokeAgent({
            result: Result.fail(refusal("Not found.", 404)),
            workspace: ACME.id,
          }),
        ),
      );
      s.expect(byRole("alert")).toHaveText("Not found.");
      s.click(byRole("button", { name: "Dismiss" }));
      s.expect(data("refused")).toBeAbsent();
      s.expect(byRole("button", { name: "Revoke builder" })).toBeDisabled(false);
    }),
  ),
);

it.effect("a guest's 404 is Not available, and another failure says why", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const guest = yield* HtmlScene.make(Viewer, {
        maybeUrl: urlFromString(`https://cairn.test${AGENTS_PATH}`),
      });
      guest.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME_MEMBER])));
      guest.pipe(remembered(ACME.id));
      guest.expect(data("loading")).toHaveText("Loading the agents...");
      guest.resolve(
        LoadAgents.make({ workspace: ACME.id }),
        agentsLoaded(ACME.id, Result.fail(refusal("Not found.", 404))),
      );
      guest.expect(byRole("heading", { name: "Not available" })).toExist();
      guest.expect(byRole("button", { name: "New agent" })).toBeAbsent();

      const broken = yield* HtmlScene.make(Viewer, {
        maybeUrl: urlFromString(`https://cairn.test${AGENTS_PATH}`),
      });
      broken.resolve(LoadMe, signedIn(meOf([PERSONAL, ACME_ADMIN])));
      broken.pipe(remembered(ACME.id));
      broken.resolve(
        LoadAgents.make({ workspace: ACME.id }),
        agentsLoaded(ACME.id, Result.fail(refusal("HTTP 500", 500))),
      );
      broken.expect(byRole("alert")).toHaveText("The agents did not load: HTTP 500");
    }),
  ),
);

// WHAT THE UPDATE MUST IGNORE

const commandsOf = (returned: { readonly commands?: ReadonlyArray<unknown> | undefined }) =>
  Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []);

/** The Agents page of Acme, as an admin, with the builder agent listed. */
const listedModel = (workspace: typeof ACME_ADMIN = ACME_ADMIN) => {
  const start = init(Option.getOrThrow(urlFromString(`https://cairn.test${AGENTS_PATH}`))).model;
  const signed = update(start, signedIn(meOf([PERSONAL, workspace]))).model;
  return update(signed, agentsLoaded(ACME.id, Result.succeed(fleetOf([builder])))).model;
};

const REVOKED = agentOf("agt_ffffffffffff", "old", "u_ada", [ROADMAP.id], ["read"], {
  revokedAt: "2026-11-06T10:00:00.000Z",
});

const IGNORED: ReadonlyArray<readonly [string, SettingsMessage]> = [
  [
    "an agents list for another workspace",
    SettingsMessage.SettledLoadAgents({
      result: Result.succeed(fleetOf([])),
      workspace: "w_zzzzzzzzzzzz",
    }),
  ],
  [
    "an agent nobody asked for",
    SettingsMessage.SettledCreateAgent({
      result: Result.succeed({ agent: builder, token: TOKEN }),
      submission: 1,
      workspace: ACME.id,
    }),
  ],
  [
    "a revocation nobody asked for",
    SettingsMessage.SettledRevokeAgent({ result: Result.void, workspace: ACME.id }),
  ],
  ["a name typed with no form open", SettingsMessage.ChangedAgentName({ name: "x" })],
  ["a PRD ticked with no form open", SettingsMessage.ToggledAgentDocument({ id: ROADMAP.id })],
  ["an action ticked with no form open", SettingsMessage.ToggledAgentAction({ action: "comment" })],
  ["a form submitted with none open", SettingsMessage.SubmittedNewAgent()],
  ["a form cancelled with none open", SettingsMessage.ClickedCancelNewAgent()],
  ["Done with no token shown", SettingsMessage.ClickedDoneWithToken()],
  ["a note dismissed that is not there", SettingsMessage.ClickedDismissAgentsNotice()],
  [
    "a revocation of an agent not listed",
    SettingsMessage.ClickedRevokeAgent({ id: "agt_zzzzzzzzzzzz" }),
  ],
  ["a member's invitation form", SettingsMessage.SubmittedInvite()],
];

it.effect.each(IGNORED)("the update ignores %s", ([, fact]) =>
  inHostedBuild(
    Effect.sync(() => {
      const model = listedModel();
      const next = update(model, settingsMessage(fact));
      expect(next.model).toEqual(model);
      expect(commandsOf(next)).toEqual([]);
    }),
  ),
);

it.effect(
  "an open form ignores a PRD that is not listed, and a submission with nothing chosen",
  () =>
    inHostedBuild(
      Effect.sync(() => {
        const opened = update(
          listedModel(),
          settingsMessage(SettingsMessage.ClickedNewAgent()),
        ).model;
        Array.forEach(
          [
            SettingsMessage.ToggledAgentDocument({ id: "doc_zzzzzzzzzzzz" }),
            SettingsMessage.SubmittedNewAgent(),
          ],
          (fact) => {
            const next = update(opened, settingsMessage(fact));
            expect(next.model).toEqual(opened);
            expect(commandsOf(next)).toEqual([]);
          },
        );
      }),
    ),
);

it.effect("an agent already revoked, or another person's for a member, is not revoked again", () =>
  inHostedBuild(
    Effect.sync(() => {
      const model = update(
        listedModel(),
        agentsLoaded(ACME.id, Result.succeed(fleetOf([REVOKED]))),
      ).model;
      const again = update(
        model,
        settingsMessage(SettingsMessage.ClickedRevokeAgent({ id: REVOKED.id })),
      );
      expect(again.model).toEqual(model);
      expect(commandsOf(again)).toEqual([]);

      const others = agentOf("agt_ffffffffffff", "scribe", "u_mia", [ROADMAP.id], ["read"]);
      const asMember = update(
        listedModel(ACME_MEMBER),
        agentsLoaded(ACME.id, Result.succeed(fleetOf([others]))),
      ).model;
      const refused = update(
        asMember,
        settingsMessage(SettingsMessage.ClickedRevokeAgent({ id: others.id })),
      );
      expect(refused.model).toEqual(asMember);
      expect(commandsOf(refused)).toEqual([]);
    }),
  ),
);

it.effect("a token that arrives after the person left the page is not kept", () =>
  inHostedBuild(
    Effect.sync(() => {
      let model = update(listedModel(), settingsMessage(SettingsMessage.ClickedNewAgent())).model;
      model = update(
        model,
        settingsMessage(SettingsMessage.ChangedAgentName({ name: "builder" })),
      ).model;
      model = update(
        model,
        settingsMessage(SettingsMessage.ToggledAgentDocument({ id: ROADMAP.id })),
      ).model;
      const saving = update(model, settingsMessage(SettingsMessage.SubmittedNewAgent()));
      expect(commandsOf(saving)).toHaveLength(1);
      const left = update(
        saving.model,
        Message.ChangedUrl({ url: { hash: "", pathname: MEMBERS_PATH, search: "" } }),
      );
      // Leaving closes the form, so the token has nowhere to be.
      const form = Option.getOrThrow(left.model.maybeHosted).settings.agents.form;
      expect(AgentForm.guards.Closed(form)).toBe(true);
      const late = update(left.model, createdSettled(builder, TOKEN));
      expect(late.model).toEqual(left.model);
      expect(commandsOf(late)).toEqual([]);
    }),
  ),
);

it.effect("every screen but the Agents page closes a token that was shown", () =>
  inHostedBuild(
    Effect.sync(() => {
      let model = update(listedModel(), settingsMessage(SettingsMessage.ClickedNewAgent())).model;
      model = update(
        model,
        settingsMessage(SettingsMessage.ChangedAgentName({ name: "builder" })),
      ).model;
      model = update(
        model,
        settingsMessage(SettingsMessage.ToggledAgentDocument({ id: ROADMAP.id })),
      ).model;
      model = update(model, settingsMessage(SettingsMessage.SubmittedNewAgent())).model;
      const shown = update(model, createdSettled(builder, TOKEN)).model;
      expect(
        AgentForm.guards.Created(Option.getOrThrow(shown.maybeHosted).settings.agents.form),
      ).toBe(true);
      Array.forEach(["/shared", `/w/${ACME.id}`, MEMBERS_PATH, "/explore"], (pathname) => {
        const left = update(shown, Message.ChangedUrl({ url: { hash: "", pathname, search: "" } }));
        expect(
          AgentForm.guards.Closed(Option.getOrThrow(left.model.maybeHosted).settings.agents.form),
        ).toBe(true);
      });
    }),
  ),
);

// THE COMMAND THE TOKEN COMES WITH

/** What a POSIX shell makes of one word: a quoted word without its quotes, with `'\\''` as one quote. */
const unquoted = (word: string): string =>
  String.startsWith("'")(word) && String.endsWith("'")(word)
    ? String.replaceAll("'\\''", "'")(String.slice(1, -1)(word))
    : word;

it.effect.prop(
  "the agent's name is one shell word whatever it holds, and reads back as the name",
  [Schema.NonEmptyString],
  ([name]) =>
    Effect.sync(() => {
      const quoted = shellQuoted(name);
      expect(unquoted(quoted)).toBe(name);
      // A word that is not plain is quoted, so no space or metacharacter of it reaches the shell.
      expect(/^[A-Za-z0-9._-]+$/u.test(quoted) || String.startsWith("'")(quoted)).toBe(true);
    }),
);

it.effect("a name with a quote, a space or a semicolon is quoted in the command", () =>
  Effect.sync(() => {
    const agent = agentOf("agt_eeeeeeeeeeee", "it's; rm -rf ~", "u_ada", [ROADMAP.id], ["comment"]);
    expect(connectCommandOf(agent)).toBe(
      "cairn connect agent 'it'\\''s; rm -rf ~' --actions comment",
    );
  }),
);

it.effect("an agent that only reads has no --actions in its command", () =>
  inHostedBuild(
    Effect.gen(function* () {
      const s = yield* atAgents(ACME_ADMIN, fleetOf([]));
      s.click(byRole("button", { name: "New agent" }));
      s.type(byRole("textbox", { name: "Agent name" }), "reader");
      s.click(byRole("checkbox", { name: "Roadmap" }));
      s.click(byRole("button", { name: "Create agent" }));
      const asked = CreateAgent.make({
        actions: ["read"],
        documents: [ROADMAP.id],
        name: "reader",
        submission: 1,
        workspace: ACME.id,
      });
      s.resolve(
        asked,
        createdSettled(
          agentOf("agt_eeeeeeeeeeee", "reader", "u_ada", [ROADMAP.id], ["read"]),
          TOKEN,
        ),
      );
      s.expect(data("agent-command")).toHaveText("cairn connect agent reader");
      s.resolve(
        LoadAgents.make({ workspace: ACME.id }),
        agentsLoaded(ACME.id, Result.succeed(fleetOf([]))),
      );
    }),
  ),
);

it.effect(
  "a token that answers an earlier submission does not take the place of the form that is waiting",
  () =>
    inHostedBuild(
      Effect.sync(() => {
        const submitted = (model: ReturnType<typeof listedModel>) => {
          const opened = update(model, settingsMessage(SettingsMessage.ClickedNewAgent())).model;
          const named = update(
            opened,
            settingsMessage(SettingsMessage.ChangedAgentName({ name: "builder" })),
          ).model;
          const chosen = update(
            named,
            settingsMessage(SettingsMessage.ToggledAgentDocument({ id: ROADMAP.id })),
          ).model;
          return update(chosen, settingsMessage(SettingsMessage.SubmittedNewAgent()));
        };
        const first = submitted(listedModel());
        const left = update(
          first.model,
          Message.ChangedUrl({ url: { hash: "", pathname: MEMBERS_PATH, search: "" } }),
        );
        const back = update(
          left.model,
          Message.ChangedUrl({ url: { hash: "", pathname: AGENTS_PATH, search: "" } }),
        );
        const reloaded = update(
          back.model,
          agentsLoaded(ACME.id, Result.succeed(fleetOf([]))),
        ).model;
        const second = submitted(reloaded);
        // The first answer arrives while the second form waits: it is not the second's.
        const late = update(second.model, createdSettled(builder, TOKEN, 1));
        expect(late.model).toEqual(second.model);
        expect(commandsOf(late)).toEqual([]);
        // The second answer is.
        const own = update(second.model, createdSettled(builder, TOKEN, 2));
        expect(
          AgentForm.guards.Created(Option.getOrThrow(own.model.maybeHosted).settings.agents.form),
        ).toBe(true);
      }),
    ),
);

it.effect("an Agents page of a workspace the person is not in closes a token that was shown", () =>
  inHostedBuild(
    Effect.sync(() => {
      let model = update(listedModel(), settingsMessage(SettingsMessage.ClickedNewAgent())).model;
      model = update(
        model,
        settingsMessage(SettingsMessage.ChangedAgentName({ name: "builder" })),
      ).model;
      model = update(
        model,
        settingsMessage(SettingsMessage.ToggledAgentDocument({ id: ROADMAP.id })),
      ).model;
      model = update(model, settingsMessage(SettingsMessage.SubmittedNewAgent())).model;
      const shown = update(model, createdSettled(builder, TOKEN)).model;
      const elsewhere = update(
        shown,
        Message.ChangedUrl({
          url: { hash: "", pathname: "/settings/w/w_zzzzzzzzzzzz/agents", search: "" },
        }),
      );
      expect(
        AgentForm.guards.Closed(
          Option.getOrThrow(elsewhere.model.maybeHosted).settings.agents.form,
        ),
      ).toBe(true);
    }),
  ),
);

it.effect(
  "the agents are listed and can be revoked when the PRDs did not load, and the form says so",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* atAgents(ACME_ADMIN, {
          agents: [builder],
          documents: [],
          documentsError: Option.some("HTTP 500"),
          members: [ADA],
        });
        s.expect(byRole("button", { name: "Revoke builder" })).toExist();
        s.click(byRole("button", { name: "New agent" }));
        s.expect(byRole("alert")).toHaveText("The PRDs did not load: HTTP 500");
        s.expect(byRole("checkbox", { name: "Roadmap" })).toBeAbsent();
      }),
    ),
);
