import { Access, MemberAccess, atLeast, type DocumentView } from "@prddd/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Option, Result, Schema, String } from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import type { Return } from "../update.ts";
import {
  NOT_FOUND,
  fetchAccess,
  inviteGuest,
  makePrivate,
  makePublic,
  removeGrant,
  setGrant,
  setMemberAccess,
} from "./api.ts";
import { focusElement } from "../dom.ts";
import { Opened, type DocumentsModel } from "./directory.ts";
import { LoadDocument } from "./documents.ts";
import { HostedMessage } from "./message.ts";
import { Account, type HostedModel } from "./model.ts";
import {
  Dialog,
  GuestAccess,
  SharingMessage,
  Step,
  isBusy,
  isFree,
  levelsFor,
  mayChangeLevel,
  shutSharing,
  type Open,
  type Roster,
  type Sharing,
  type Subject,
} from "./sharing.ts";

// WHAT THE SHARING DIALOG DOES. `update.ts` calls `sharingUpdated` for each `SharingMessage` and
// for Escape while the dialog is open; nothing else of it is shared.

/** A fact of the sharing dialog, as the hosted Message that carries it. */
export const sharingMessage = (message: SharingMessage) =>
  hostedMessage(HostedMessage.Sharing({ message }));

type Commands = NonNullable<Return["commands"]>;

/** The status of a refusal that says the person may no longer manage the PRD. */
const FORBIDDEN = 403;

// COMMANDS
//
// Each carries the number of the request it answers, which its answer carries back.

/** Asks who has access to a PRD, and why. */
export const LoadAccess = Command.make(
  "LoadAccess",
  { args: { document: Schema.String, request: Schema.Int }, mode: "switch" },
  ({ document, request }) =>
    fetchAccess(document).pipe(
      Effect.result,
      Effect.map((result) =>
        sharingMessage(SharingMessage.SettledLoadAccess({ document, request, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks for an invitation to read or comment on a PRD, by email. */
export const InviteGuest = Command.make(
  "InviteGuest",
  {
    args: {
      access: GuestAccess,
      document: Schema.String,
      email: Schema.String,
      request: Schema.Int,
    },
  },
  ({ access, document, email, request }) =>
    inviteGuest(document, email, access).pipe(
      Effect.result,
      Effect.map((result) =>
        sharingMessage(SharingMessage.SettledInviteGuest({ document, request, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Sets what every member of the workspace has on a PRD. */
export const SetMemberAccess = Command.make(
  "SetMemberAccess",
  { args: { document: Schema.String, memberAccess: MemberAccess, request: Schema.Int } },
  ({ document, memberAccess, request }) =>
    setMemberAccess(document, memberAccess).pipe(
      Effect.result,
      Effect.map((result) =>
        sharingMessage(
          SharingMessage.SettledSetMemberAccess({ document, memberAccess, request, result }),
        ),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Sets a person's own level on a PRD. */
export const SetGrant = Command.make(
  "SetGrant",
  {
    args: { access: Access, document: Schema.String, request: Schema.Int, userId: Schema.String },
  },
  ({ access, document, request, userId }) =>
    setGrant(document, userId, access).pipe(
      Effect.result,
      Effect.map((result) =>
        sharingMessage(SharingMessage.SettledChangeGrant({ document, request, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Takes a person's own level on a PRD away. */
export const RemoveGrant = Command.make(
  "RemoveGrant",
  { args: { document: Schema.String, request: Schema.Int, userId: Schema.String } },
  ({ document, request, userId }) =>
    removeGrant(document, userId).pipe(
      Effect.result,
      Effect.map((result) =>
        sharingMessage(SharingMessage.SettledChangeGrant({ document, request, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Makes a PRD public, saying the person saw what that exposes. Only the dialog's second step starts it. */
export const MakePublic = Command.make(
  "MakePublic",
  { args: { document: Schema.String, request: Schema.Int } },
  ({ document, request }) =>
    makePublic(document).pipe(
      Effect.result,
      Effect.map((result) =>
        sharingMessage(
          SharingMessage.SettledSetVisibility({ document, request, result, visibility: "public" }),
        ),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Makes a PRD private. */
export const MakePrivate = Command.make(
  "MakePrivate",
  { args: { document: Schema.String, request: Schema.Int } },
  ({ document, request }) =>
    makePrivate(document).pipe(
      Effect.result,
      Effect.map((result) =>
        sharingMessage(
          SharingMessage.SettledSetVisibility({ document, request, result, visibility: "private" }),
        ),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Where focus goes: into the dialog when it opens, back to "Share" when it shuts. */
export const FocusTarget = Schema.Literals(["dialog", "share"]);

/** What each target is in the page. */
export const FOCUS_SELECTORS: Record<typeof FocusTarget.Type, string> = {
  dialog: "[data-sharing]",
  share: "[data-share-button]",
};

/** Moves focus to the dialog or to the "Share" button, scrolling it into view. */
export const FocusSharing = Command.make(
  "FocusSharing",
  { args: { target: FocusTarget } },
  ({ target }) =>
    focusElement(FOCUS_SELECTORS[target]).pipe(
      Effect.ignore,
      Effect.as(sharingMessage(SharingMessage.CompletedFocus())),
    ),
);

// THE MODEL

/** The PRD the reader shows, as the dialog's subject: what "Share" was clicked on. */
const subjectOf = (hosted: HostedModel, view: DocumentView): Subject => ({
  access: view.access,
  id: view.id,
  memberAccess: view.memberAccess,
  title: view.title,
  visibility: view.visibility,
  workspaceName: Option.flatMap(
    Option.liftPredicate(hosted.account, Account.guards.SignedIn),
    ({ me }) =>
      Option.map(
        Array.findFirst(me.workspaces, (workspace) => workspace.id === view.workspaceId),
        (workspace) => workspace.name,
      ),
  ),
});

/** Whether the person may change who has access to the PRD. */
export const canManage = (subject: Subject): boolean => atLeast(subject.access, "manage");

/** The reader's copy of the PRD, with what the dialog changed in it, so the next "Share" starts from it. */
const documentsWith = (documents: DocumentsModel, subject: Subject): DocumentsModel =>
  Opened.guards.Shown(documents.opened) && documents.opened.view.id === subject.id
    ? UiStruct.evolve(documents, {
        opened: (shown) =>
          Opened.guards.Shown(shown)
            ? Opened.Shown({
                document: shown.document,
                trace: shown.trace,
                view: UiStruct.evolve(shown.view, {
                  memberAccess: () => subject.memberAccess,
                  visibility: () => subject.visibility,
                }),
              })
            : shown,
      })
    : documents;

/** A person the dialog lists. */
const personOf = (roster: Roster, userId: string) =>
  Array.findFirst(roster.people, (person) => person.userId === userId);

/** The PRD as the roster says the server holds it: what every member has, and whether it is public. */
const currentSubject = (subject: Subject, roster: Roster): Subject =>
  UiStruct.evolve(subject, {
    memberAccess: () => roster.memberAccess,
    visibility: () => roster.visibility,
  });

/** The dialog once who has access has arrived. */
const openedWith = (subject: Subject, roster: Roster): Open =>
  Dialog.Open({
    guestAccess: "read",
    guestEmail: "",
    maybeRoster: Option.some(roster),
    step: Step.Idle(),
    subject,
  });

/**
 * What a Message of the sharing dialog does. A Message that no longer matches what the dialog holds
 * (a late answer for another PRD or another request, a click on something no longer drawn) leaves
 * the Model as it is.
 */
export const sharingUpdated = (
  model: Model,
  hosted: HostedModel,
  message: SharingMessage,
): Return => {
  const ignored: Return = { model };
  const { dialog, requests } = hosted.sharing;
  /** The number the next request takes. */
  const next = requests + 1;
  const hostedSet = (changed: HostedModel, commands: Commands): Return => ({
    commands,
    model: UiStruct.evolve(model, { maybeHosted: () => Option.some(changed) }),
  });
  /** The dialog changed, and the count of requests it has sent, when it sent one. */
  const dialogSet = (
    changed: Dialog,
    commands: Commands = [],
    sent: Sharing["requests"] = requests,
  ): Return =>
    hostedSet(
      UiStruct.evolve(hosted, { sharing: () => ({ dialog: changed, requests: sent }) }),
      commands,
    );
  /** The dialog changed along with the reader's copy of the PRD. */
  const subjectSet = (changed: Open, commands: Commands = [], sent = requests): Return =>
    hostedSet(
      UiStruct.evolve(hosted, {
        documents: (documents) => documentsWith(documents, changed.subject),
        sharing: () => ({ dialog: changed, requests: sent }),
      }),
      commands,
    );
  const maybeOpen = Option.liftPredicate(dialog, Dialog.guards.Open);
  /** The open dialog of a person who manages the PRD, with nothing out and no refusal unread. */
  const maybeFree = Option.filter(
    maybeOpen,
    ({ step, subject }) => canManage(subject) && isFree(step),
  );
  const stepSet = (open: Open, step: Step, commands: Commands = [], sent = requests) =>
    dialogSet(UiStruct.evolve(open, { step: () => step }), commands, sent);
  /** A request starts: the dialog says what it waits for, and the Command carries its number. */
  const started = (open: Open, label: string, command: (request: number) => Commands[number]) =>
    stepSet(open, Step.Working({ label, request: next }), [command(next)], next);
  /** The open dialog of `document` that is waiting for the answer to request `request`. */
  const maybeWorking = (document: string, request: number) =>
    Option.filter(
      maybeOpen,
      ({ step, subject }) =>
        subject.id === document && Step.guards.Working(step) && step.request === request,
    );
  /** What a refused request leaves: its reason, and the dialog as it was. */
  const refusedWith = (open: Open, refused: { readonly message: string }) =>
    stepSet(open, Step.Refused({ message: refused.message }));
  /** What a change that went through leaves: the list is asked for again, as the server has it now. */
  const refreshed = (open: Open) =>
    stepSet(
      open,
      Step.Refreshing({ request: next }),
      [LoadAccess.make({ document: open.subject.id, request: next })],
      next,
    );
  return SharingMessage.match(message, {
    ChangedGuestAccess: ({ access }) =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) => dialogSet(UiStruct.evolve(open, { guestAccess: () => access })),
      }),
    ChangedGuestEmail: ({ email }) =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) => dialogSet(UiStruct.evolve(open, { guestEmail: () => email })),
      }),
    ChangedMemberAccess: ({ memberAccess }) =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) =>
          memberAccess === open.subject.memberAccess
            ? ignored
            : started(open, "Changing what members can do...", (request) =>
                SetMemberAccess.make({ document: open.subject.id, memberAccess, request }),
              ),
      }),
    CompletedFocus: () => ignored,
    ChangedPersonAccess: ({ access, userId }) =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) =>
          Option.match(
            Option.flatMap(open.maybeRoster, (roster) => personOf(roster, userId)),
            {
              onNone: () => ignored,
              onSome: (person) =>
                mayChangeLevel(person) &&
                access !== person.access &&
                Array.contains(levelsFor(person, open.subject.memberAccess), access)
                  ? started(open, `Changing ${person.name}'s access...`, (request) =>
                      SetGrant.make({ access, document: open.subject.id, request, userId }),
                    )
                  : ignored,
            },
          ),
      }),
    ClickedCancelStep: () =>
      Option.match(maybeOpen, {
        onNone: () => ignored,
        onSome: (open) =>
          Step.guards.ConfirmingPublic(open.step) || Step.guards.ConfirmingPrivate(open.step)
            ? stepSet(open, Step.Idle())
            : ignored,
      }),
    // A request that is out, or a list that is on its way, cannot be walked away from: its answer
    // would have nowhere to go, and a refusal of the list says the person lost their access.
    ClickedClose: () =>
      Dialog.guards.Closed(dialog) || (Dialog.guards.Open(dialog) && isBusy(dialog.step))
        ? ignored
        : dialogSet(Dialog.Closed(), [FocusSharing.make({ target: "share" })]),
    ClickedConfirmPrivate: () =>
      Option.match(maybeOpen, {
        onNone: () => ignored,
        onSome: (open) =>
          Step.guards.ConfirmingPrivate(open.step) &&
          canManage(open.subject) &&
          open.subject.visibility === "public"
            ? started(open, "Making the PRD private...", (request) =>
                MakePrivate.make({ document: open.subject.id, request }),
              )
            : ignored,
      }),
    // The one request that says the person has read what becomes public.
    ClickedConfirmPublic: () =>
      Option.match(maybeOpen, {
        onNone: () => ignored,
        onSome: (open) =>
          Step.guards.ConfirmingPublic(open.step) &&
          canManage(open.subject) &&
          open.subject.visibility === "private"
            ? started(open, "Making the PRD public...", (request) =>
                MakePublic.make({ document: open.subject.id, request }),
              )
            : ignored,
      }),
    ClickedDismissRefusal: () =>
      Option.match(maybeOpen, {
        onNone: () => ignored,
        onSome: (open) => (Step.guards.Refused(open.step) ? stepSet(open, Step.Idle()) : ignored),
      }),
    ClickedMakePrivate: () =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) =>
          open.subject.visibility === "public" ? stepSet(open, Step.ConfirmingPrivate()) : ignored,
      }),
    ClickedMakePublic: () =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) =>
          open.subject.visibility === "private" ? stepSet(open, Step.ConfirmingPublic()) : ignored,
      }),
    ClickedRemovePerson: ({ userId }) =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) =>
          Option.match(
            Option.filter(
              Option.flatMap(open.maybeRoster, (roster) => personOf(roster, userId)),
              (person) => person.reason === "invited",
            ),
            {
              onNone: () => ignored,
              onSome: (person) =>
                started(open, `Removing ${person.name}...`, (request) =>
                  RemoveGrant.make({ document: open.subject.id, request, userId }),
                ),
            },
          ),
      }),
    ClickedShare: () =>
      Option.match(
        Option.filter(Option.liftPredicate(hosted.documents.opened, Opened.guards.Shown), () =>
          Dialog.guards.Closed(dialog),
        ),
        {
          onNone: () => ignored,
          onSome: ({ view }) => {
            const subject = subjectOf(hosted, view);
            // The route lists who has access for the people who manage the PRD alone; everyone
            // else is shown what the reader already holds.
            return canManage(subject)
              ? dialogSet(
                  Dialog.Loading({ request: next, subject }),
                  [
                    LoadAccess.make({ document: view.id, request: next }),
                    FocusSharing.make({ target: "dialog" }),
                  ],
                  next,
                )
              : dialogSet(
                  Dialog.Open({
                    guestAccess: "read",
                    guestEmail: "",
                    maybeRoster: Option.none(),
                    step: Step.Idle(),
                    subject,
                  }),
                  [FocusSharing.make({ target: "dialog" })],
                );
          },
        },
      ),
    SettledChangeGrant: ({ document, request, result }) =>
      Option.match(maybeWorking(document, request), {
        onNone: () => ignored,
        onSome: (open) =>
          Result.match(result, {
            onFailure: (refused) => refusedWith(open, refused),
            onSuccess: () => refreshed(open),
          }),
      }),
    SettledInviteGuest: ({ document, request, result }) =>
      Option.match(maybeWorking(document, request), {
        onNone: () => ignored,
        onSome: (open) =>
          Result.match(result, {
            onFailure: (refused) => refusedWith(open, refused),
            onSuccess: (invitation) =>
              dialogSet(
                UiStruct.evolve(open, {
                  guestEmail: () => "",
                  maybeRoster: Option.map((roster: Roster) =>
                    UiStruct.evolve(roster, { invitations: Array.append(invitation) }),
                  ),
                  step: () => Step.Idle(),
                }),
              ),
          }),
      }),
    SettledLoadAccess: ({ document, request, result }) =>
      Dialog.match(dialog, {
        Closed: () => ignored,
        Failed: () => ignored,
        Loading: (loading) =>
          loading.subject.id === document && loading.request === request
            ? Result.match(result, {
                onFailure: (refused) =>
                  dialogSet(Dialog.Failed({ error: refused.message, subject: loading.subject })),
                // The roster says what the server holds now, which the reader's copy may not.
                onSuccess: (roster) =>
                  subjectSet(openedWith(currentSubject(loading.subject, roster), roster)),
              })
            : ignored,
        Open: (open) =>
          open.subject.id === document &&
          Step.guards.Refreshing(open.step) &&
          open.step.request === request
            ? Result.match(result, {
                // A person who changed their own level may have no access to this list any more:
                // the dialog shuts, and the reader asks for the PRD again, with the access it has now.
                onFailure: (refused) =>
                  refused.status === FORBIDDEN || refused.status === NOT_FOUND
                    ? hostedSet(
                        UiStruct.evolve(hosted, {
                          documents: (documents) =>
                            UiStruct.evolve(documents, {
                              opened: () => Opened.Loading({ document }),
                            }),
                          sharing: shutSharing,
                        }),
                        [LoadDocument.make({ document })],
                      )
                    : refusedWith(open, refused),
                onSuccess: (roster) =>
                  subjectSet(
                    UiStruct.evolve(open, {
                      maybeRoster: () => Option.some(roster),
                      step: () => Step.Idle(),
                      subject: (subject) => currentSubject(subject, roster),
                    }),
                  ),
              })
            : ignored,
      }),
    SettledSetMemberAccess: ({ document, memberAccess, request, result }) =>
      Option.match(maybeWorking(document, request), {
        onNone: () => ignored,
        onSome: (open) =>
          Result.match(result, {
            onFailure: (refused) => refusedWith(open, refused),
            // What the members have decides who is listed, so the list is asked for again.
            onSuccess: () => {
              const changed = UiStruct.evolve(open, {
                subject: (subject) =>
                  UiStruct.evolve(subject, { memberAccess: () => memberAccess }),
              });
              return subjectSet(
                UiStruct.evolve(changed, { step: () => Step.Refreshing({ request: next }) }),
                [LoadAccess.make({ document, request: next })],
                next,
              );
            },
          }),
      }),
    SettledSetVisibility: ({ document, request, result, visibility }) =>
      Option.match(maybeWorking(document, request), {
        onNone: () => ignored,
        onSome: (open) =>
          Result.match(result, {
            onFailure: (refused) => refusedWith(open, refused),
            onSuccess: () =>
              subjectSet(
                UiStruct.evolve(open, {
                  step: () => Step.Idle(),
                  subject: (subject) => UiStruct.evolve(subject, { visibility: () => visibility }),
                }),
              ),
          }),
      }),
    SubmittedGuest: () =>
      Option.match(maybeFree, {
        onNone: () => ignored,
        onSome: (open) => {
          const email = String.trim(open.guestEmail);
          return String.isNonEmpty(email)
            ? started(open, `Inviting ${email}...`, (request) =>
                InviteGuest.make({
                  access: open.guestAccess,
                  document: open.subject.id,
                  email,
                  request,
                }),
              )
            : ignored;
        },
      }),
  });
};
