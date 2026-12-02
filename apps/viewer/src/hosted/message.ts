import { MyWorkspace } from "@prddd/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

import { Refused } from "./api.ts";
import { BillingMessage } from "./billing.ts";
import { DocumentsMessage } from "./directory.ts";
import { DiscussionMessage } from "./discussion.ts";
import { DocLinksMessage } from "./docLinks.ts";
import { EditorMessage } from "./editorModel.ts";
import { HistoryMessage } from "./historyModel.ts";
import { LiveMessage } from "./liveModel.ts";
import { Identity, Provider } from "./model.ts";
import { PlanSourceMessage } from "./plan.ts";
import { SettingsMessage } from "./settings.ts";
import { SharingMessage } from "./sharing.ts";

/**
 * What happens on the hosted build's screens, named as facts. The viewer's `Message` holds one as
 * `Hosted`, so the hosted update matches them all in one place and the reader's matches none.
 */
export const HostedMessage = UiSchema.TaggedEnum({
  /** What happens on the PRD list and in the reader of a hosted PRD (`directory.ts`). */
  Documents: { message: DocumentsMessage },
  /** What happens to the links between PRDs and the backlinks (`docLinksUpdate.ts`). */
  DocLinks: { message: DocLinksMessage },
  /** What happens to the comment threads (`discussion.ts`). */
  Discussion: { message: DiscussionMessage },
  /** What happens to the plan's source revision and approvals (`planSource.ts`). */
  PlanSource: { message: PlanSourceMessage },
  /** What happens on the Members and Agents pages and the invitation page (`settings.ts`). */
  Settings: { message: SettingsMessage },
  /** What happens in a PRD's sharing dialog (`sharing.ts`). */
  Sharing: { message: SharingMessage },
  /** What happens on the billing page (`billing.ts`). */
  Billing: { message: BillingMessage },
  /** What happens in the markdown editor (`editorModel.ts`). */
  Editor: { message: EditorMessage },
  /** What happens in a PRD's revision history (`historyModel.ts`). */
  History: { message: HistoryMessage },
  /** What happens at the room socket of the document that is open (`liveModel.ts`). */
  Live: { message: LiveMessage },
  /** The sign-in screen's email field changed. */
  ChangedEmail: { email: Schema.String },
  /** The new workspace's name field changed. */
  ChangedWorkspaceName: { name: Schema.String },
  /** "Back" on the sign-in screen that "Sign in" drew in place of a screen open to anyone. */
  ClickedBackFromSignIn: {},
  /** "Cancel" beside the new workspace's name. */
  ClickedCancelNewWorkspace: {},
  /** "New team workspace…" in the switcher. */
  ClickedNewTeamWorkspace: {},
  /** "Shared with you" in the switcher. */
  ClickedSharedWithYou: {},
  /** "Sign in" in the top bar, or on a screen that asks for an account: the sign-in screen in its place. */
  ClickedSignIn: {},
  /** One of the sign-in screen's provider buttons. */
  ClickedSignInWith: { provider: Provider },
  /** The switcher's button in the top bar. */
  ClickedSwitcher: {},
  /** A workspace in the switcher. */
  ClickedWorkspace: { id: Schema.String },
  /** The browser stored (or refused to store) the workspace a person opened. */
  CompletedRememberWorkspace: {},
  /** `POST /api/workspaces`: the workspace it made, or why it did not. */
  SettledCreateWorkspace: { result: Schema.Result(Schema.toType(MyWorkspace), Schema.String) },
  /** The first `GET /api/me`: who is signed in, or the sentence that says it did not load. */
  SettledLoadMe: { result: Schema.Result(Identity, Schema.String) },
  /** The email link's request: sent, or refused. */
  SettledMagicLink: { result: Schema.Result(Schema.Void, Refused) },
  /** A provider's sign-in request: the provider's address to go to, or the refusal. */
  SettledProviderSignIn: {
    provider: Provider,
    result: Schema.Result(Schema.String, Refused),
  },
  /** The sign-in screen's email form: "Email me a link", or Enter in the field. */
  SubmittedEmail: {},
  /** The new workspace's name form: "Create", or Enter in the field. */
  SubmittedWorkspaceName: {},
});
export type HostedMessage = typeof HostedMessage.Type;
