import { Me, Way } from "@prddd/contract/hosted";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

import { BillingModel } from "./billing.ts";
import { DocumentsModel } from "./directory.ts";
import { DocLinks } from "./docLinks.ts";
import { Discussion } from "./discussion.ts";
import { PlanSource } from "./plan.ts";
import { Editor } from "./editorModel.ts";
import { History } from "./historyModel.ts";
import { Live } from "./liveModel.ts";
import { HostedRoute } from "./route.ts";
import { SettingsModel } from "./settings.ts";
import { Sharing } from "./sharing.ts";

/** A way in that goes through a provider's own page. */
export const Provider = Schema.Literals(["github", "google", "cloudflare"]);
export type Provider = typeof Provider.Type;

// A way into prddd: a provider's page, or a link sent by email. The contract declares them, and the
// Worker reports which are on.
export { Way };

/** How the sign-in screen offers one way: its kind says which control it is, its label what it reads. */
export interface WayOffer {
  readonly kind: "provider" | "link";
  readonly label: string;
  /** What the screen calls it when it says the way is not turned on. */
  readonly name: string;
}

/**
 * Every way the viewer knows how to ask for. The screen draws a way from this table, so another
 * provider is one entry here and one literal in `Provider`.
 */
export const WAYS: Record<Way, WayOffer> = {
  email: { kind: "link", label: "Email me a link", name: "Email sign-in" },
  github: { kind: "provider", label: "Continue with GitHub", name: "GitHub sign-in" },
  google: { kind: "provider", label: "Continue with Google", name: "Google sign-in" },
  cloudflare: { kind: "provider", label: "Continue with Cloudflare", name: "Cloudflare sign-in" },
};

/** The ways, in the order the sign-in screen lists them. */
export const KNOWN_WAYS: ReadonlyArray<Way> = Way.literals;

/** What the first `GET /api/me` found: who is signed in, or which ways in the sign-in screen offers. */
export const Identity = UiSchema.TaggedEnum({
  SignedIn: { maybeLast: Schema.Option(Schema.String), me: Schema.toType(Me) },
  SignedOut: { ways: Schema.Array(Way) },
});
export type Identity = typeof Identity.Type;

/**
 * Where a sign-in stands: nothing asked, a request on its way, a link sent, a first Cloudflare sign-in
 * waiting for its emailed link, or a refusal to show.
 */
export const SignInStatus = UiSchema.TaggedEnum({
  Asking: {},
  Confirming: {},
  Idle: {},
  Refused: { message: Schema.String },
  Sent: { email: Schema.String },
});
export type SignInStatus = typeof SignInStatus.Type;

/** The workspace switcher in the top bar: shut, listing the workspaces, or asking for a new one's name. */
export const Switcher = UiSchema.TaggedEnum({
  Closed: {},
  Listing: {},
  Naming: {
    isCreating: Schema.Boolean,
    maybeError: Schema.Option(Schema.String),
    name: Schema.String,
  },
});
export type Switcher = typeof Switcher.Type;

/** The person at the page: not known yet, unreachable, signed out or signed in. */
export const Account = UiSchema.TaggedEnum({
  Checking: {},
  Failed: { error: Schema.String },
  SignedIn: { me: Schema.toType(Me), switcher: Switcher },
  SignedOut: {
    email: Schema.String,
    /** The sign-in screen stands in place of a screen open to anyone, which "Sign in" drew. */
    isSigningIn: Schema.Boolean,
    status: SignInStatus,
    ways: Schema.Array(Way),
  },
});
export type Account = typeof Account.Type;

/**
 * What the hosted build holds beside the viewer's own Model: the account, and the screen the
 * address names (none for a path the build has no screen for). It exists only when the source is
 * hosted.
 */
export const HostedModel = Schema.Struct({
  account: Account,
  /** The `doc:` links of the PRD the reader shows, resolved, and the PRDs that link to it (`docLinksUpdate.ts`). */
  docLinks: DocLinks,
  /** The billing page (`billing.ts`). */
  billing: BillingModel,
  /** The comment threads of the PRD the reader shows, and what is being written in them (`discussion.ts`). */
  discussion: Discussion,
  /** The PRD list and the PRD the reader shows (`directory.ts`). */
  documents: DocumentsModel,
  /** The markdown editor and its draft (`editorModel.ts`). */
  editor: Editor,
  /** A PRD's revision history and the restore of one (`historyModel.ts`). */
  history: History,
  /** The room socket of the document that is open, and what it has told the screens (`liveModel.ts`). */
  live: Live,
  /** What Better Auth reported in the address the page opened at, when a sign-in sent the person back unsigned. */
  maybeCallbackError: Schema.Option(Schema.String),
  /** The workspace the person opened last, which `/` goes back to: what the browser kept, then each one they open. */
  maybeLast: Schema.Option(Schema.String),
  maybeRoute: Schema.Option(HostedRoute),
  /** The plan's source revision and approvals for the PRD the reader shows (`planSource.ts`). */
  planSource: PlanSource,
  /** The Members and Agents pages and the invitation page (`settings.ts`). */
  settings: SettingsModel,
  /** The "Share" dialog of the PRD the reader shows (`sharing.ts`). */
  sharing: Sharing,
});
export type HostedModel = typeof HostedModel.Type;
