import { redact, RedactionError } from "@prddd/core/redact";
import {
  Array,
  Config,
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Record,
  Redacted,
  Schema,
  String,
} from "effect";
import { MainCheckout } from "./main-checkout.ts";
import { DEFAULT_KEY_VARIABLES, TYPESAFE_API_KEY } from "./models.ts";
import { loadConfig } from "./workspace.ts";

/** An unreadable or malformed secret source must never be included in a diagnostic. */
export class RedactionSourceError extends Schema.TaggedError<RedactionSourceError>()(
  "RedactionSourceError",
  {},
) {
  override get message() {
    return "Cannot safely read the repository's redaction sources.";
  }
}

/**
 * A line of a direnv `.envrc` that calls one of direnv's own stdlib directives with plain words:
 * no quoting, expansion, redirection or command list, so it cannot set a value from a literal.
 */
const directive =
  /^[ \t]*(?:use|layout|dotenv|dotenv_if_exists|source_env|source_env_if_exists|source_up|PATH_add|path_add|watch_file|watch_dir|strict_env|unstrict_env|direnv_version)(?:[ \t]+[^\s;&|<>()$`'"\\#=]+)*[ \t]*(?:#.*)?$/u;

/**
 * Read every assignment, including overwritten values. Reject syntax we cannot safely interpret.
 * A direnv `.envrc` (`shell`) also calls direnv's directives, such as `use flake`: those lines
 * are skipped, and any other line still has to parse as an assignment, a comment or a blank.
 */
const assignments = (text: string, shell: boolean) =>
  Effect.gen(function* () {
    const source = String.replace(/\r\n?/g, "\n")(text);
    const line =
      /(?:[ \t]*(?:#[^\n]*)?(?:\n|$)|[ \t]*(?:export[ \t]+)?(?<name>[\w.-]+)(?:[ \t]*=[ \t]*|:[ \t]+)(?:"(?:(?:\\[\s\S]|[^"\\])*)"|'(?:(?:\\[\s\S]|[^'\\])*)'|`(?:(?:\\[\s\S]|[^`\\])*)`|(?:[^\s'"`#\n][^#\n]*|))[ \t]*(?:#[^\n]*)?(?:\n|$))/gy;
    const values: Array<string> = [];
    // loop: a sticky match must consume each source character, including quoted multiline values.
    while (line.lastIndex < String.length(source)) {
      const position = line.lastIndex;
      const matched = line.exec(source);
      if (matched === null || String.isEmpty(matched[0])) {
        const command = Array.headNonEmpty(String.split("\n")(String.slice(position)(source)));
        if (!shell || !directive.test(command)) return yield* new RedactionSourceError();
        line.lastIndex = position + String.length(command) + 1;
        continue;
      }
      const name = Option.fromNullishOr(matched.groups?.name);
      if (Option.isSome(name)) {
        const setting = Config.option(Config.String(name.value));
        const fromFile = yield* setting.parse(ConfigProvider.fromDotEnvContents(matched[0]));
        const current = yield* setting;
        if (Option.isSome(fromFile)) values.push(fromFile.value);
        if (Option.isSome(current)) values.push(current.value);
      }
    }
    return values;
  });

export class Redactor extends Context.Service<
  Redactor,
  {
    readonly redact: (
      jsonl: string,
      format?: "jsonl" | "json",
    ) => Effect.Effect<
      Effect.Success<ReturnType<typeof redact>>,
      RedactionSourceError | RedactionError
    >;
  }
>()("@prddd/cli/Redactor") {
  static readonly layer = Layer.effect(
    Redactor,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const checkout = yield* MainCheckout;
      const readSources = Effect.gen(function* () {
        const root = yield* checkout.root;
        const config = yield* loadConfig;
        const names = yield* fs.readDirectory(root);
        const values = yield* Effect.forEach(
          Array.filter(names, String.startsWith(".env")),
          (name) =>
            Effect.gen(function* () {
              const file = path.join(root, name);
              const info = yield* fs.stat(file);
              if (info.type === "Directory") return [];
              if (info.type !== "File") return yield* new RedactionSourceError();
              const bytes = yield* fs.readFile(file);
              const text = yield* Effect.try(() =>
                new TextDecoder("utf-8", { fatal: true }).decode(bytes),
              );
              return yield* assignments(text, name === ".envrc");
            }),
        );
        const credentials = Array.dedupe(
          Array.appendAll(
            Array.append(Record.values(DEFAULT_KEY_VARIABLES), TYPESAFE_API_KEY),
            Array.getSomes(
              Array.map(
                [
                  config.planner.keyEnv,
                  config.planner.gatewayTokenEnv,
                  config.judge.gatewayTokenEnv,
                ],
                Option.fromUndefinedOr,
              ),
            ),
          ),
        );
        const fromEnvironment = yield* Effect.forEach(credentials, (name) =>
          Config.option(Config.Redacted(name)),
        );
        return {
          env: Array.flatten(values),
          credentials: Array.map(Array.getSomes(fromEnvironment), Redacted.value),
          deny: config.redact.deny,
        };
      }).pipe(
        Effect.provideService(MainCheckout, checkout),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(() => new RedactionSourceError()),
      );
      return Redactor.of({
        redact: (jsonl, format) =>
          Effect.flatMap(readSources, (secrets) => redact(jsonl, secrets, format)),
      });
    }),
  );
}
