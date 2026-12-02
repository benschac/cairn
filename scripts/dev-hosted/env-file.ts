// The optional `apps/hosted/.env.local` of a local stack: GitHub and Google sign-in, turned on by the
// operator's own OAuth app. See spec.hosted-launch.local-development.sign-in-and-seed-data.
//
// The names of the hosted declaration's bindings are not written out here: a provider's two are
// made from its own name, and `apps/hosted/src/local-settings.ts` names the setting that lists the
// ways in.

import { Array, Config, ConfigProvider, Effect, FileSystem, Option, Record, String } from "effect";

/** The providers a file may turn on, in the order the sign-in screen lists them. */
const PROVIDERS = ["github", "google"] as const;

/** Where the file is, from the checkout's root. */
export const ENV_FILE = "apps/hosted/.env.local";

/** What a local stack takes from the file. */
export interface LocalAuth {
  /** The providers turned on, in the order the sign-in screen lists them. */
  readonly providers: ReadonlyArray<string>;
  /** The id and secret of each provider turned on, by the name the declaration binds them to. */
  readonly credentials: { readonly [name: string]: string };
}

/**
 * The providers of a stack from the text of its env file, or none when there is no file. A provider
 * is on only when both of its values are set to something; every other line is ignored.
 */
export const authOf = (text: Option.Option<string>) =>
  Effect.gen(function* () {
    const source = ConfigProvider.fromDotEnvContents(Option.getOrElse(text, () => ""));
    /** A value the file sets to something besides blanks. */
    const valueOf = (name: string) =>
      Config.option(Config.String(name))
        .parse(source)
        .pipe(
          Effect.map(Option.map(String.trim)),
          Effect.map(Option.filter(String.isNonEmpty)),
          // An unreadable line is a value that is not there.
          Effect.orElseSucceed(() => Option.none<string>()),
        );
    const found = yield* Effect.forEach(PROVIDERS, (provider) => {
      const prefix = String.toUpperCase(provider);
      const id = `${prefix}_CLIENT_ID`;
      const secret = `${prefix}_CLIENT_SECRET`;
      return Effect.all([valueOf(id), valueOf(secret)]).pipe(
        Effect.map(([idValue, secretValue]) =>
          Option.all([idValue, secretValue]).pipe(
            Option.map(([idSet, secretSet]) => ({
              provider,
              entries: [[id, idSet] as const, [secret, secretSet] as const],
            })),
          ),
        ),
      );
    });
    const on = Array.getSomes(found);
    return {
      providers: Array.map(on, ({ provider }): string => provider),
      credentials: Record.fromEntries(Array.flatMap(on, ({ entries }) => entries)),
    } satisfies LocalAuth;
  });

/** The address to register with a provider: where Better Auth receives its callback. */
export const callbackOf = (origin: string, provider: string) =>
  `${origin}/api/auth/callback/${provider}`;

/**
 * Reads the env file under `root`: none when it does not exist. Any other failure to read it
 * fails, so a file that is there and cannot be read is not mistaken for no file.
 */
export const readAuth = (root: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs.readFileString(`${root}/${ENV_FILE}`).pipe(
      Effect.map(Option.some),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
      Effect.flatMap(authOf),
    ),
  );
