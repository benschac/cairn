import { LinkFromPath, NoteId, NoteKind, SessionId, TaskStep } from "@prddd/contract";
import type { Config, LabelledNote, Step } from "@prddd/contract";
import { noteQuestions } from "@prddd/core/judging/questions";
import { activeJudge, yesNoOf } from "@prddd/core/judging/verdicts";
import { sectionsOf } from "@prddd/core/sections";
import type { NoteInput } from "@prddd/core/judging/questions";
import {
  Array,
  Console,
  Effect,
  Equal,
  Layer,
  Number,
  Option,
  Record,
  Ref,
  Result,
  Schema,
  Stdio,
  Stream,
  String,
  Struct,
  flow,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { argumentsFor, gitOfCheckout } from "../operations/link.ts";
import { liveNoteAddOperation, liveNoteResolveOperation, noteFailure } from "../operations/note.ts";
import { runOperation, errorOf } from "../operations/run.ts";
import { reportOperationError } from "../operations/cli.ts";
import { Judge } from "../judge.ts";
import { LinkArgError, stepsOfArgs } from "../link-args.ts";

import { TraceStore } from "../trace-store.ts";
import { WriteLog } from "../write-log.ts";
import { loadConfig, loadManifest, loadPrd, loadSpec } from "../workspace.ts";
import { DEFAULT_BASE, linkArguments, planOf, withLinkSnapshot } from "./link.ts";

/** The flags that are the note's own, not link arguments. */
const OWN_FLAGS = ["--author", "--body", "--kind", "--session"];

/**
 * The tokens without the note's own flags, as `--flag value` and as `--flag=value`. What is left are
 * the link arguments, because `stepsOfArgs` refuses a flag it does not know.
 */
const withoutOwnFlags = (tokens: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.match(tokens, {
    onEmpty: () => [],
    onNonEmpty: ([token, ...rest]) =>
      Option.match(String.match(/^(--[^=]+)(=.*)?$/su)(token), {
        onNone: () => Array.prepend(withoutOwnFlags(rest), token),
        onSome: ([, name = token, inline]) =>
          Array.contains(OWN_FLAGS, name)
            ? withoutOwnFlags(inline === undefined ? Array.drop(rest, 1) : rest)
            : Array.prepend(withoutOwnFlags(rest), token),
      }),
  });

/** The arguments after the first `word`. */
const afterWord =
  (word: string) =>
  (args: ReadonlyArray<string>): ReadonlyArray<string> =>
    Option.match(
      Array.findFirstIndex(args, (arg) => arg === word),
      { onNone: () => [], onSome: (at) => Array.drop(args, at + 1) },
    );

/** The arguments after `note` and then `add`, in the order they were typed. */
const tokensAfterAdd = Effect.map(
  Effect.flatMap(Stdio.Stdio, ({ args }) => args),
  flow(afterWord("note"), afterWord("add")),
);

/** All of standard input, as text. */
const readStdin = Effect.flatMap(Stdio.Stdio, ({ stdin }) =>
  Stream.mkString(Stream.decodeText(stdin)),
);

/** The id of the last task among the steps. */
const lastTaskOf = (steps: ReadonlyArray<Step>) =>
  Option.map(Array.findLast(steps, Schema.is(TaskStep)), ({ id }) => id);

/** Why a note with no link arguments is refused. */
const NO_ANCHOR = "a note needs link arguments to anchor it";

/** The labels that ask for a change: they are kept only when the note is actionable. */
const ACTIONABLE_LABELS = ["blocker", "bug", "breaks_spec"];

/**
 * The title of what the anchor names: the last task or section among its steps, else the anchor
 * path itself, when no step names one that exists.
 */
const titleOf = (steps: ReadonlyArray<Step>, anchor: string) =>
  Effect.map(Effect.all([loadPrd, loadSpec, loadManifest]), ([prd, spec, manifest]) => {
    const sections = Array.appendAll(sectionsOf(prd), sectionsOf(spec));
    return Option.getOrElse(
      Option.flatMap(
        Array.findLast(steps, (step) => step.kind === "task" || step.kind === "section"),
        (step) =>
          step.kind === "task"
            ? Option.map(
                Array.findFirst(manifest.tasks, ({ id }) => Equal.equals(id, step.id)),
                ({ title }) => title,
              )
            : step.kind === "section"
              ? Option.map(
                  Array.findFirst(sections, ({ id }) => Equal.equals(id, step.id)),
                  ({ title }) => title,
                )
              : Option.none<string>(),
      ),
      () => anchor,
    );
  });

/**
 * What the judge says about a note (`spec.sessions.notes.labels`): its label with the label's
 * probability, when that is at or above `judge.minProbability` and, for a label that asks for a
 * change, `actionable` is not `no`. Otherwise `null`. A judge error is a warning on standard
 * error and `null`: a note is never lost to the judge.
 */
const labelOf = Effect.fn("noteAdd.labelOf")(function* (input: NoteInput, judge: Config["judge"]) {
  const asked = yield* Effect.serviceOption(Judge);
  return yield* Option.match(asked, {
    onNone: () => Effect.succeed<LabelledNote | null>(null),
    onSome: (service) =>
      service.ask(noteQuestions, [{ input, label: "the note" }]).pipe(
        Effect.map((all): LabelledNote | null =>
          Option.match(Array.head(all), {
            onNone: () => null,
            onSome: (outcomes) =>
              Result.match(outcomes.label, {
                onFailure: () => null,
                onSuccess: ({ label, probabilities }) =>
                  Option.match(
                    Option.filter(
                      Record.get(probabilities, label),
                      Number.isGreaterThanOrEqualTo(judge.minProbability),
                    ),
                    {
                      onNone: () => null,
                      onSome: (probability) =>
                        Array.contains(ACTIONABLE_LABELS, label) &&
                        yesNoOf(outcomes.actionable, judge) === "no"
                          ? null
                          : { label, probability },
                    },
                  ),
              }),
          }),
        ),
        Effect.catchTag("JudgeError", (error) =>
          Effect.as(
            Console.error(`Warning: the note is stored without a label. ${error.message}`),
            null,
          ),
        ),
      ),
  });
});

/**
 * `prd note add`: stores a note anchored at the link the `tokens` name, which may hold the note's
 * own flags too, and prints `<note id> <link to the note>`, `/note/<id>` after `DEFAULT_BASE`. The body is `body`, else standard
 * input. A link argument it refuses, or no link arguments, fails the command, which exits 1.
 */
interface NoteOptions {
  readonly author: string;
  readonly body: Option.Option<string>;
  readonly kind: NoteKind;
  readonly session: Option.Option<string>;
}
export const addAt = Effect.fn("note.addAt")(function* (
  options: NoteOptions,
  steps: ReadonlyArray<Step>,
  base: string = DEFAULT_BASE,
) {
  const store = yield* TraceStore;
  if (Array.isReadonlyArrayEmpty(steps)) {
    return yield* new LinkArgError({ reason: NO_ANCHOR });
  }
  const anchor = yield* Schema.encodeEffect(LinkFromPath)(steps);
  const session = yield* Option.match(options.session, {
    onNone: () => Effect.succeed(Option.none<SessionId>()),
    onSome: (id) => Effect.map(Schema.decodeUnknownEffect(SessionId)(id), Option.some),
  });
  const task = yield* Option.match(lastTaskOf(steps), {
    onNone: () =>
      Option.match(session, {
        onNone: () => Effect.succeed(null),
        onSome: (id) => Effect.map(store.get(id), ({ taskId }) => taskId),
      }),
    onSome: Effect.succeed,
  });
  const body = yield* Option.match(options.body, {
    onNone: () => readStdin,
    onSome: Effect.succeed,
  });
  const label = yield* Effect.flatMap(
    Effect.all([loadConfig, titleOf(steps, anchor)]),
    ([config, title]) => labelOf({ body, kind: options.kind, title }, activeJudge(config.judge)),
  );
  // The note and its entry in the operation's changes are stored together, so an operation
  // interrupted after the insert reports the note it stored, and a retry does not add it again.
  const log = yield* Effect.serviceOption(WriteLog);
  const note = yield* Effect.uninterruptible(
    store
      .addNote({
        anchor,
        author: options.author,
        body,
        kind: options.kind,
        label,
        resolvedAt: null,
        session: Option.getOrNull(session),
        status: "open",
        task,
      })
      .pipe(
        Effect.tap((added) =>
          Option.match(log, {
            onNone: () => Effect.void,
            onSome: ({ changed }) =>
              Ref.update(changed, Array.append(`.cairn/cairn.db#notes/${added.id}`)),
          }),
        ),
      ),
  );
  // A `note` step ends a link and may not follow code, so the note's link is the note alone.
  const path = yield* Schema.encodeEffect(LinkFromPath)([{ id: note.id, kind: "note" as const }]);
  return { note, link: base + path };
});
export const noteAdd = Effect.fn("noteAdd")(function* (
  options: NoteOptions & { readonly tokens: ReadonlyArray<string> },
) {
  const plan = yield* planOf;
  const steps = yield* Effect.fromResult(stepsOfArgs(withoutOwnFlags(options.tokens), plan));
  const { note, link } = yield* addAt(options, steps);
  yield* Console.log(`${note.id} ${link}`);
  return note;
});
/** Resolve the note ID and print its result on the terminal. */
export const noteResolve = Effect.fn("noteResolve")(function* (id: string) {
  const store = yield* TraceStore;
  const noteId = yield* Schema.decodeUnknownEffect(NoteId)(id);
  const note = yield* store.resolveNote(noteId);
  yield* Console.log(`${note.id} resolved`);
  return note;
});

/**
 * The judge when `TYPESAFE_API_KEY` or `judge.gatewayTokenEnv` is set, and none otherwise. A judge
 * that cannot be built, such as a `judge.gatewayTokenEnv` variable that is not set, is a warning on
 * standard error and no judge: a note is never lost to the judge.
 */
export const judgeFor = (config: Config) =>
  Judge.whenConfigured(config).pipe(
    Layer.catchTag("JudgeError", (error) =>
      Layer.effectDiscard(
        Console.error(`Warning: notes are stored without labels. ${error.message}`),
      ),
    ),
  );

const addCommand = Command.make(
  "add",
  Struct.assign(linkArguments, {
    author: Flag.String("author").pipe(
      Flag.withDescription("Who wrote it: agent:t2, human:Ada or orchestrator"),
    ),
    body: Flag.optional(
      Flag.String("body").pipe(
        Flag.withDescription("The note, as markdown; standard input when it is not given"),
      ),
    ),
    kind: Flag.Literals("kind", NoteKind.literals).pipe(Flag.withDescription("note or review")),
    session: Flag.optional(
      Flag.String("session").pipe(Flag.withDescription("The session the note hangs off")),
    ),
  }),
  ({ author, body, kind, session }) =>
    Effect.gen(function* () {
      const tokens = yield* tokensAfterAdd;
      const anchor = yield* argumentsFor(withoutOwnFlags(tokens)).pipe(
        // A note without an anchor is refused before standard input is read, so a terminal does
        // not wait for an end of input that only leads to the refusal.
        Effect.filterOrFail(Array.isReadonlyArrayNonEmpty, () =>
          noteFailure(new LinkArgError({ reason: NO_ANCHOR })),
        ),
        Effect.mapError((error) => errorOf(error, [])),
        reportOperationError,
      );
      const text = yield* Option.match(body, { onNone: () => readStdin, onSome: Effect.succeed });
      const note = yield* runOperation(liveNoteAddOperation, {
        author,
        kind,
        session: Option.getOrNull(session),
        body: text,
        anchor,
      }).pipe(reportOperationError);
      yield* Console.log(`${note.id} ${note.link}`);
    }).pipe(withLinkSnapshot, Effect.provide(gitOfCheckout)),
).pipe(Command.withDescription("Store a note or a review finding anchored at a link"));

const resolveCommand = Command.make(
  "resolve",
  { id: Argument.String("id").pipe(Argument.withDescription("The note to resolve")) },
  ({ id }) =>
    runOperation(liveNoteResolveOperation, { id }).pipe(
      reportOperationError,
      Effect.flatMap((note) => Console.log(`${note.id} resolved`)),
    ),
).pipe(Command.withDescription("Mark a note resolved"));

export const noteCommand = Command.make("note").pipe(
  Command.withDescription("Add a note or a review finding, or resolve one"),
  Command.withSubcommands([addCommand, resolveCommand]),
);
