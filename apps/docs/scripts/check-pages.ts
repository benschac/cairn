import { Array, Effect, Option, Schema, String } from "effect";
import { prd } from "../../../packages/cli/src/commands/index.ts";
import { pathsOf } from "./reference.ts";

class MissingCommand extends Schema.TaggedError<
  MissingCommand,
  { readonly brand: unique symbol }
>()("MissingCommand", {
  file: Schema.String,
  line: Schema.Int,
  command: Schema.String,
}) {
  override get message() {
    return `${this.file}:${this.line} names prd ${this.command}, which no longer exists`;
  }
}

/** Every command path of the CLI, as space-joined words: "plan", "session put". */
const commandPaths = Array.map(Array.drop(pathsOf(prd, []), 1), (path) =>
  Array.join(Array.drop(path, 1), " "),
);

/** Where `prd <words>` starts: inline code, or a fenced line, optionally after `$`, `pnpm` or a pipe. */
const INLINE_COMMAND = /\x60prd((?:\s+[\w-]+)*)/gu;
const FENCED_COMMAND = /(?:^|[|&;])\s*(?:\$\s+)?(?:pnpm\s+)?prd((?:[ \t]+[\w-]+)*)/gu;

/** The first word sequence that is not a command: a word that is no command, or no subcommand of one that has them. */
const unknownCommand = (
  words: ReadonlyArray<string>,
  paths: ReadonlyArray<string>,
  prefix = "",
): Option.Option<string> =>
  Array.matchLeft(words, {
    onEmpty: () => Option.none(),
    onNonEmpty: (word, rest) => {
      const next = prefix === "" ? word : prefix + " " + word;
      return Array.contains(paths, next)
        ? unknownCommand(rest, paths, next)
        : prefix === "" || Array.some(paths, String.startsWith(prefix + " "))
          ? Option.some(next)
          : Option.none();
    },
  });

const commandsOf = (line: string, fenced: boolean) =>
  Array.map(
    Array.fromIterable(String.matchAll(fenced ? FENCED_COMMAND : INLINE_COMMAND)(line)),
    ([, tail]) =>
      Array.takeWhile(
        Array.filter(
          String.split(/\s+/u)(Option.getOrElse(Option.fromUndefinedOr(tail), () => "")),
          String.isNonEmpty,
        ),
        (word) => !String.startsWith("-")(word),
      ),
  );

export const checkPages = (
  pages: ReadonlyArray<{ readonly file: string; readonly markdown: string }>,
  paths: ReadonlyArray<string> = commandPaths,
) =>
  Effect.forEach(
    pages,
    ({ file, markdown }) =>
      Effect.forEach(
        Array.mapAccum(String.split("\n")(markdown), false, (inFence, line) => {
          const toggled = String.startsWith("```")(String.trim(line));
          return [toggled ? !inFence : inFence, { line, fenced: inFence && !toggled }] as const;
        })[1],
        ({ line, fenced }, index) =>
          Effect.forEach(
            commandsOf(line, fenced),
            (words) =>
              Option.match(unknownCommand(words, paths), {
                onNone: () => Effect.void,
                onSome: (command) =>
                  Effect.fail(new MissingCommand({ file, line: index + 1, command })),
              }),
            { discard: true },
          ),
        { discard: true },
      ),
    { discard: true },
  );
