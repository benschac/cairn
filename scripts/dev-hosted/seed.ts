// Seeds a new local data directory with a workspace, three people, two PRDs and their comment
// threads, through the hosted API as those people would use it. The seed has no route of its own and
// writes no row, so an API change that breaks the product breaks the seed. See
// spec.hosted-launch.local-development.sign-in-and-seed-data.

import { NoteId, Quote, SectionId } from "@prddd/contract";
import { DocumentId, HostedApi, WorkspaceId, type RevisionId } from "@prddd/contract/hosted";
import {
  Array,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Runtime,
  Schema,
  String,
} from "effect";
import {
  Cookies,
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { replaceFile } from "../../packages/cli/src/atomic-write.ts";

/** The file in the data directory that says the seed finished. */
export const SEEDED_FILE = "seeded.json";

/** The claim a running command makes on the data directory; emptying the directory leaves it. */
const RUNNING_FILE = "running.json";

/** The addresses the seed signs in as, on the `.test` domain, which nobody can register. */
export const PEOPLE = {
  owner: "owner@prddd.test",
  member: "member@prddd.test",
  guest: "guest@prddd.test",
} as const;

/** What the seed made: the three addresses, the workspace and the two documents. */
export const Seeded = Schema.Struct({
  owner: Schema.String,
  member: Schema.String,
  guest: Schema.String,
  workspace: WorkspaceId,
  roadmap: DocumentId,
  launchPlan: DocumentId,
});
export type Seeded = typeof Seeded.Type;

const SeededJson = Schema.fromJsonString(Seeded);

/** The data directory's seed record, none when there is no file or it cannot be read. */
const seededIn = Effect.fn("seededIn")(function* (dataDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(dataDir, SEEDED_FILE)).pipe(Effect.option);
  return Option.flatMap(text, Schema.decodeUnknownOption(SeededJson));
});

/**
 * What a start does with the data directory before anything runs on it. A directory with a seed
 * record is kept and the record returned. One with none holds nothing finished, a first start or a
 * seed that was interrupted, so everything but the running claim is removed. `reset` removes it even
 * when a record is there.
 */
export const wipedUnlessSeeded = Effect.fn("wipedUnlessSeeded")(function* (
  dataDir: string,
  reset: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const seeded = reset ? Option.none<Seeded>() : yield* seededIn(dataDir);
  if (Option.isNone(seeded)) {
    // The record goes first, so a wipe that stops midway leaves a directory that starts over.
    yield* fs.remove(path.join(dataDir, SEEDED_FILE), { force: true });
    yield* fs.readDirectory(dataDir).pipe(
      Effect.map(Array.filter((entry) => entry !== RUNNING_FILE)),
      Effect.flatMap((entries) =>
        Effect.forEach(
          entries,
          (entry) => fs.remove(path.join(dataDir, entry), { recursive: true, force: true }),
          { discard: true },
        ),
      ),
    );
  }
  return seeded;
});

/** Records that the seed finished. It is written last, and whole or not at all. */
export const recordSeeded = Effect.fn("recordSeeded")(function* (dataDir: string, seeded: Seeded) {
  const path = yield* Path.Path;
  const text = yield* Schema.encodeEffect(Schema.fromJsonString(Seeded, { space: 2 }))(seeded);
  yield* replaceFile(path.join(dataDir, SEEDED_FILE), `${text}\n`);
});

/** The lines the command prints for the seeded people, from the seed record. */
export const peopleBlock = (seeded: Seeded) => [
  "  sign in as",
  `    owner   ${seeded.owner}`,
  `    member  ${seeded.member}`,
  `    guest   ${seeded.guest}`,
  "  Enter an address on the sign-in screen. Its link is printed here.",
];

/** The subjects of a sign-in link and of an invitation, as the Worker's mail has them. */
export const SIGN_IN_SUBJECT = "Sign in to prddd";
export const INVITATION_SUBJECT = "Invitation to prddd";

const escaped = String.replaceAll(/[.*+?^$|(){}[\]\\]/gu, "\\$&");

/**
 * The link in a printed mail line to `email` with `subject`: `mail to <email> · <subject> · <link>`,
 * anywhere in the line, since the command prefixes the lines it passes on.
 */
export const printedLink = (line: string, email: string, subject: string) =>
  Option.flatMap(
    String.match(
      new RegExp(`mail to ${escaped(email)} · ${escaped(subject)} · (https?://\\S+)`, "u"),
    )(line),
    (found) => Array.get(found, 1),
  );

/** No mail line to an address came in time. */
export class MailNeverPrinted extends Schema.TaggedError<
  MailNeverPrinted,
  { readonly brand: unique symbol }
>()("MailNeverPrinted", { email: Schema.String, subject: Schema.String }) {
  override get message() {
    return `no "${this.subject}" mail to ${this.email} was printed`;
  }
}

/** Where the Worker's printed links come from, which is all that signs a person in locally. */
export interface Mailbox {
  /**
   * Runs `send`, then waits for the line it prints to `email` with `subject` and returns its link. The
   * wait starts before `send` runs, so a line printed at once is not missed.
   */
  readonly linkAfter: <E, R>(
    email: string,
    subject: string,
    send: Effect.Effect<unknown, E, R>,
  ) => Effect.Effect<string, E | MailNeverPrinted, R>;
}

/** A step of the seed failed: which one, and what the API or the network said. */
export class SeedFailed extends Schema.TaggedError<SeedFailed, { readonly brand: unique symbol }>()(
  "SeedFailed",
  { step: Schema.String, reason: Schema.String },
) {
  // The command prints this message itself, so the runtime does not print it again.
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `seeding failed at "${this.step}": ${this.reason}`;
  }
}

/** A printed sign-in link was followed and gave no session cookie. */
class NoSession extends Schema.TaggedError<NoSession, { readonly brand: unique symbol }>()(
  "NoSession",
  { status: Schema.Int, location: Schema.String },
) {
  override get message() {
    return `the sign-in link gave no session (status ${this.status}, to ${this.location})`;
  }
}

/** The sign-in screen's request was answered with an error. */
class SignInRefused extends Schema.TaggedError<SignInRefused, { readonly brand: unique symbol }>()(
  "SignInRefused",
  { status: Schema.Int, body: Schema.String },
) {
  override get message() {
    return `sign-in was refused with status ${this.status}: ${this.body}`;
  }
}

/** A response that is not a failure, or ¬SignInRefused¬ with the answer's text. */
const refusedUnlessOk = (response: HttpClientResponse.HttpClientResponse) =>
  response.status < 400
    ? Effect.succeed(response)
    : Effect.flatMap(response.text, (body) => new SignInRefused({ status: response.status, body }));

/** What an error says. The API's errors and the client's all carry a message. */
const reasonOf = (error: unknown) =>
  Predicate.hasProperty(error, "message") && Predicate.isString(error.message)
    ? error.message
    : "unknown error";

/** A PRD the seed made: its ID, its latest revision and the draft it came from. */
interface Drafted {
  readonly id: DocumentId;
  readonly revision: RevisionId;
  readonly draft: Draft;
}

/** Names a step, so that a failure inside it is reported as a `SeedFailed` at that step. */
const step = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError((error) => new SeedFailed({ step: name, reason: reasonOf(error) })));

/** A PRD to seed: its versions are appended one by one, each saved as a revision. */
interface Draft {
  readonly slug: string;
  readonly title: string;
  readonly versions: readonly [string, string, string];
  /** The passage and its section that the document's thread is about. */
  readonly passage: { readonly section: string; readonly quote: string };
}

const ROADMAP: Draft = {
  slug: "roadmap",
  title: "Roadmap",
  versions: [
    "# Roadmap {#prd.roadmap}\n\n## Goals {#prd.goals}\n\nShip the first public version by the end of the quarter.\n",
    "\n## Milestones {#prd.milestones}\n\nAlpha in week four, beta in week eight.\n",
    "\n## Risks {#prd.risks}\n\nThe launch depends on the sign-in work landing first.\n",
  ],
  passage: {
    section: "prd.goals",
    quote: "Ship the first public version by the end of the quarter.",
  },
};

const LAUNCH_PLAN: Draft = {
  slug: "launch-plan",
  title: "Launch plan",
  versions: [
    "# Launch plan {#prd.launch}\n\n## Audience {#prd.audience}\n\nTeams that write their product requirements in markdown.\n",
    "\n## Channels {#prd.channels}\n\nAnnounce on the day the public version ships.\n",
    "\n## Checklist {#prd.checklist}\n\nThe docs, the demo and the pricing page are ready.\n",
  ],
  passage: {
    section: "prd.channels",
    quote: "Announce on the day the public version ships.",
  },
};

/** The token at the end of an invitation link, `/invite/<token>`. */
const inviteTokenOf = (link: string) =>
  Option.flatMap(String.match(/\/invite\/([^/?#\s]+)/u)(link), (found) => Array.get(found, 1));

/**
 * Makes the workspace, the people, the documents and the threads at `origin`, the viewer's address,
 * and returns what it made. `mailbox` is where the Worker's printed links come from.
 */
export const seed = Effect.fn("seed")(function* (options: {
  readonly origin: string;
  readonly mailbox: Mailbox;
}) {
  const { origin, mailbox } = options;
  const http = yield* HttpClient.HttpClient;

  /** Asks for a sign-in link as the sign-in screen does, follows it and returns the API as that person. */
  const signedIn = (email: string) =>
    Effect.gen(function* () {
      const link = yield* mailbox.linkAfter(
        email,
        SIGN_IN_SUBJECT,
        HttpClientRequest.post(`${origin}/api/auth/sign-in/magic-link`).pipe(
          HttpClientRequest.setHeader("origin", origin),
          HttpClientRequest.bodyJson({ email, callbackURL: "/" }),
          Effect.flatMap(http.execute),
          Effect.flatMap(refusedUnlessOk),
        ),
      );
      // The link answers with a redirect and the session cookie. The redirect is left unfollowed,
      // because the cookie is on the answer to the link, not on the page it leads to.
      const answered = yield* http
        .get(link)
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
      const cookie = Cookies.toCookieHeader(answered.cookies);
      if (String.isEmpty(cookie))
        return yield* new NoSession({
          status: answered.status,
          location: Option.getOrElse(Headers.get(answered.headers, "location"), () => ""),
        });
      return yield* HttpApiClient.make(HostedApi, {
        baseUrl: origin,
        transformClient: HttpClient.mapRequest(HttpClientRequest.setHeaders({ origin, cookie })),
      });
    });

  /** Accepts the invitation a printed link leads to, as the person it was sent to. */
  const accepted = (api: typeof owner, link: string) =>
    Effect.gen(function* () {
      const token = yield* Effect.fromOption(inviteTokenOf(link));
      yield* api.members.acceptInvite({ params: { token } });
    });

  /** Creates a PRD from its first version and saves the others after it, so it has three revisions. */
  const drafted = (api: typeof owner, workspace: WorkspaceId, draft: Draft) =>
    Effect.gen(function* () {
      const created = yield* api.documents.create({
        params: { id: workspace },
        payload: {
          clientId: `seed-${draft.slug}`,
          title: draft.title,
          markdown: draft.versions[0],
        },
      });
      const latest = yield* Effect.reduce(
        Array.drop(draft.versions, 1),
        () => ({ revision: created.current.prd, markdown: draft.versions[0] }),
        (from, addition, index) =>
          api.revisions
            .save({
              params: { id: created.id },
              payload: {
                kind: "prd",
                base: from.revision,
                clientId: `seed-${draft.slug}-${index + 2}`,
                markdown: `${from.markdown}${addition}`,
              },
            })
            .pipe(Effect.map((saved) => ({ revision: saved.id, markdown: saved.markdown }))),
      );
      return { id: created.id, revision: latest.revision, draft };
    });

  /** Starts the thread on a PRD's passage, as the person `api` is signed in as. */
  const started = (api: typeof owner, document: Drafted, body: string) =>
    api.discussion.start({
      params: { id: document.id },
      payload: {
        clientId: `seed-${document.draft.slug}-thread`,
        body,
        anchor: {
          document: document.id,
          on: "prd",
          quote: Quote.make(document.draft.passage.quote),
          revision: document.revision,
          section: SectionId.make(document.draft.passage.section),
        },
      },
    });

  const replied = (api: typeof owner, document: Drafted, root: NoteId, body: string) =>
    api.discussion.reply({
      params: { id: document.id, root },
      payload: { clientId: `seed-${document.draft.slug}-reply`, body },
    });

  const owner = yield* step("the owner signs in", signedIn(PEOPLE.owner));
  const acme = yield* step(
    "the owner creates the workspace Acme",
    owner.workspaces.create({ payload: { name: "Acme" } }),
  );

  const memberInvitation = yield* step(
    "the owner invites the member",
    mailbox.linkAfter(
      PEOPLE.member,
      INVITATION_SUBJECT,
      owner.members.inviteMember({
        params: { id: acme.id },
        payload: { email: PEOPLE.member, role: "member" },
      }),
    ),
  );
  const member = yield* step("the member signs in", signedIn(PEOPLE.member));
  yield* step("the member accepts the invitation", accepted(member, memberInvitation));

  const roadmap = yield* step(
    "the owner imports Roadmap and saves it twice",
    drafted(owner, acme.id, ROADMAP),
  );
  yield* step(
    "the owner makes Roadmap public",
    owner.visibility.change({
      params: { id: roadmap.id },
      payload: { visibility: "public", acknowledged: true },
    }),
  );
  const launchPlan = yield* step(
    "the owner creates Launch plan and saves it twice",
    drafted(owner, acme.id, LAUNCH_PLAN),
  );

  const guestInvitation = yield* step(
    "the owner invites the guest to Roadmap",
    mailbox.linkAfter(
      PEOPLE.guest,
      INVITATION_SUBJECT,
      owner.members.inviteGuest({
        params: { id: roadmap.id },
        payload: { email: PEOPLE.guest, access: "comment" },
      }),
    ),
  );
  const guest = yield* step("the guest signs in", signedIn(PEOPLE.guest));
  yield* step("the guest accepts the invitation", accepted(guest, guestInvitation));

  const roadmapThread = yield* step(
    "the member starts a thread on Roadmap",
    started(member, roadmap, "Is the end of the quarter realistic for a public version?"),
  );
  yield* step(
    "the guest replies on Roadmap",
    replied(guest, roadmap, roadmapThread.id, "It is, if sign-in lands in the first month."),
  );
  const launchThread = yield* step(
    "the owner starts a thread on Launch plan",
    started(owner, launchPlan, "Should the announcement wait for the docs?"),
  );
  yield* step(
    "the member replies on Launch plan",
    replied(member, launchPlan, launchThread.id, "Yes, hold it until the docs are published."),
  );

  return Seeded.make({
    ...PEOPLE,
    workspace: acme.id,
    roadmap: roadmap.id,
    launchPlan: launchPlan.id,
  });
});
