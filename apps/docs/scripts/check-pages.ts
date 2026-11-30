import { Array, Effect, Schema, String } from "effect";
import { commands } from "../../../packages/cli/src/commands/index.ts";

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

export const checkPages = (
  pages: ReadonlyArray<{ readonly file: string; readonly markdown: string }>,
  names: ReadonlyArray<string> = Array.map(commands, (command) => command.name),
) =>
  Effect.forEach(
    pages,
    ({ file, markdown }) =>
      Effect.forEach(
        String.split("\n")(markdown),
        (line, index) =>
          Effect.forEach(
            Array.fromIterable(String.matchAll(/\x60prd\s+([\w-]+)/gu)(line)),
            ([, name]) =>
              name !== undefined && !String.startsWith("-")(name) && !Array.contains(names, name)
                ? Effect.fail(new MissingCommand({ file, line: index + 1, command: name }))
                : Effect.void,
            { discard: true },
          ),
        { discard: true },
      ),
    { discard: true },
  );
