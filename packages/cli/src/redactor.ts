import { redact, RedactionError } from "@prddd/core/redact";
import {
  Array,
  Config,
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  HashSet,
  Layer,
  Option,
  Path,
  Record,
  Redacted,
  Result,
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
 * A line of a direnv `.envrc` that calls one of direnv's own stdlib directives that set no variable
 * from a file, with plain words: no quoting, expansion, redirection or command list, so it cannot set
 * a value from a literal.
 */
const directive =
  /^[ \t]*(?:use|layout|PATH_add|path_add|watch_file|watch_dir|strict_env|unstrict_env|direnv_version)(?:[ \t]+[^\s;&|<>()$`'"\\#=]+)*[ \t]*(?:#.*)?$/u;
/**
 * A direnv directive that loads a file the redactor reads itself: with no argument, `dotenv` loads
 * the root `.env` and `source_env` loads nothing; with one, it names a root `.env*` file. Any
 * other loader, such as `source_up` (an ancestor's `.envrc`) or a path with a directory, is refused.
 */
const loader =
  /^[ \t]*(?:dotenv|dotenv_if_exists|source_env|source_env_if_exists)(?:[ \t]+(?<file>\.env[\w.-]*))?[ \t]*(?:#.*)?$/u;

/**
 * Read every assignment, including overwritten values. Reject syntax we cannot safely interpret.
 * A direnv `.envrc` (`shell`, holding the root's `.env*` directories) also calls direnv's
 * directives, such as `use flake`: those that load nothing the redactor does not read are skipped,
 * and any other line still has to parse as an assignment, a comment or a blank.
 */
const assignments = (text: string, shell: Option.Option<HashSet.HashSet<string>>) =>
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
        const loaded = Option.fromNullishOr(loader.exec(command));
        // A root `.env*` directory is not read, and direnv would load the `.env` or `.envrc` in it.
        const skipped = Option.exists(
          shell,
          (directories) =>
            directive.test(command) ||
            Option.exists(
              loaded,
              (match) =>
                !Option.exists(Option.fromNullishOr(match.groups?.file), (name) =>
                  HashSet.has(directories, name),
                ),
            ),
        );
        if (!skipped) return yield* new RedactionSourceError();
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
        const entries = yield* Effect.forEach(
          Array.filter(names, String.startsWith(".env")),
          (name) =>
            Effect.gen(function* () {
              const info = yield* fs.stat(path.join(root, name));
              if (info.type !== "File" && info.type !== "Directory")
                return yield* new RedactionSourceError();
              return info.type === "Directory" ? Result.fail(name) : Result.succeed(name);
            }),
        );
        const [files, directories] = Array.partition(entries, (entry) => entry);
        const skippedDirectories = HashSet.fromIterable(directories);
        const values = yield* Effect.forEach(files, (name) =>
          Effect.gen(function* () {
            const bytes = yield* fs.readFile(path.join(root, name));
            const text = yield* Effect.try(() =>
              new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            );
            return yield* assignments(
              text,
              name === ".envrc" ? Option.some(skippedDirectories) : Option.none(),
            );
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
                  config.judge.openai.keyEnv,
                  Option.getOrUndefined(
                    Option.flatMapNullishOr(
                      Option.fromUndefinedOr(config.gateway),
                      (gateway) => gateway.tokenEnv,
                    ),
                  ),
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
