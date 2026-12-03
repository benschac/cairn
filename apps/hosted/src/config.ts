import { Way, httpsHref, supportHref } from "@prddd/contract/hosted";
import {
  Array,
  Config,
  ConfigProvider,
  Effect,
  HashSet,
  Option,
  Predicate,
  Redacted,
  Schema,
  String,
  Struct,
} from "effect";

export const Domain = Schema.Union([
  Schema.Literal("localhost"),
  Schema.String.check(
    Schema.isPattern(
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu,
    ),
  ),
]);
export const StageName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/u),
);

/**
 * The stage an operator names with PRDDD_STAGE, if any. CAIRN_STAGE was its old name: a shell that still sets only
 * that one would get the package scripts' default stage, prod, so it fails before anything is planned or deployed.
 */
export const configuredStage = Config.flatMap(
  Config.all({
    stage: Config.option(Config.schema(StageName, "PRDDD_STAGE")),
    retired: Config.option(Config.String("CAIRN_STAGE")),
  }),
  ({ stage, retired }) =>
    Option.isNone(stage) && Option.isSome(retired)
      ? Config.fail(
          new ConfigProvider.SourceError({
            message: "CAIRN_STAGE was renamed PRDDD_STAGE. Set PRDDD_STAGE and unset CAIRN_STAGE.",
          }),
        )
      : Config.succeed(stage),
);

/** The stage being deployed: Alchemy's `--stage`, which PRDDD_STAGE must match when it is set. */
export const deployStage = (active: string) =>
  Config.flatMap(
    configuredStage,
    Option.match({
      onNone: () => Config.succeed(active),
      onSome: (explicit) =>
        explicit === active
          ? Config.succeed(active)
          : Config.fail(
              new ConfigProvider.SourceError({
                message: "PRDDD_STAGE must match the Alchemy --stage.",
              }),
            ),
    }),
  );

export const BillingMode = Schema.Literals(["managed", "off"]);

/** How sign-in links and invitations leave: `send` mails them, `print` writes them to the log. */
export const MailMode = Schema.Literals(["send", "print"]);

/** Where payments go: `stripe` is the provider, `fixture` applies a plan at once and calls no one. */
export const PaymentsMode = Schema.Literals(["stripe", "fixture"]);

/**
 * The origin links, cookies and redirects use: `http` or `https`, a host and perhaps a port, and nothing
 * after them. Its spelling is not canonical: `Example.test` and `localhost:80` are origins too.
 */
export const Origin = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^/?#@\\\s]+$/iu),
  Schema.makeFilter((s: string) => Option.isSome(Schema.decodeOption(Schema.URLFromString)(s))),
);

/** The hosts a local run serves from: the only origins on which the local-only settings are allowed. */
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];

/** What every local-only secret begins with. Such a secret is in the repo and protects nothing. */
export const LOCAL_ONLY_PREFIX = "local-only-";

/** The origin a deployment has when it sets none: its domain over HTTPS. */
export const originFor = (domain: string, explicit: Option.Option<string>) =>
  Option.getOrElse(explicit, () => `https://${domain}`);
export const DeploymentFields = Schema.Struct({
  PRDDD_DOMAIN: Domain,
  PRDDD_STAGE: StageName,
  PRDDD_AUTH: Schema.String,
  PRDDD_BILLING: BillingMode,
  PRDDD_SOCIAL_IMAGE: Schema.String.check(
    Schema.makeFilter((s: string) => Option.isSome(httpsHref(s))),
  ),
  PRDDD_SUPPORT: Schema.String.check(
    Schema.makeFilter((s: string) => Option.isSome(supportHref(s))),
  ),
  PRDDD_ORIGIN: Schema.optional(Origin),
  PRDDD_MAIL: Schema.optional(MailMode),
  PRDDD_PAYMENTS: Schema.optional(PaymentsMode),
});
/** Every setting a deployment may leave out, which keeps its default. */
type OptionalFields = "PRDDD_ORIGIN" | "PRDDD_MAIL" | "PRDDD_PAYMENTS";
export type DeploymentInput = Record<
  Exclude<keyof typeof DeploymentFields.Encoded, OptionalFields>,
  string
> &
  Partial<Record<OptionalFields, string | undefined>> & {
    AUTH_SECRET?: string | undefined;
    OPERATOR_TOKEN: unknown;
    STRIPE_SECRET_KEY: string;
    STRIPE_WEBHOOK_SECRET: string;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    /** The client ID of the operator's public Cloudflare OAuth client, which has no secret. */
    PRDDD_CLOUDFLARE_CLIENT_ID?: string | undefined;
  };

export class SettingsInvalid extends Schema.TaggedError<
  SettingsInvalid,
  { readonly brand: unique symbol }
>()("SettingsInvalid", { message: Schema.String }) {}

export const authWays = Effect.fn("authWays")(function* (raw: string) {
  const names = Array.filter(Array.map(String.split(raw, ","), String.trim), String.isNonEmpty);
  const ways = yield* Effect.forEach(names, (name) =>
    Schema.decodeUnknownEffect(Way)(name).pipe(
      Effect.mapError(
        () => new SettingsInvalid({ message: `PRDDD_AUTH names ${name}, which is not a way in.` }),
      ),
    ),
  );
  if (Array.isReadonlyArrayEmpty(ways))
    return yield* new SettingsInvalid({ message: "PRDDD_AUTH names no way in." });
  return HashSet.fromIterable(ways);
});

/** The shortest OPERATOR_TOKEN a deployment accepts; `openssl rand -base64 32` prints 44 characters. */
export const OPERATOR_TOKEN_MIN_LENGTH = 32;

/** A secret is set when it has something other than whitespace: a blank one would fail at its first use. */
export const presentSecret = Schema.is(
  Schema.String.check(Schema.makeFilter((s: string) => String.isNonEmpty(String.trim(s)))),
);

/** The settings that hold a secret, which a local run fills with a `local-only-` value. */
const SECRET_SETTINGS = [
  "AUTH_SECRET",
  "OPERATOR_TOKEN",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
] as const;

/**
 * Keeps the local settings off a real site: mail that is printed, payments that are a fixture and a
 * secret that is in the repo all fail unless the domain is `localhost` and `origin`'s host is
 * `localhost` or `127.0.0.1`. The error
 * names the setting and never the secret's value.
 */
const localOnlyGuard = Effect.fn("localOnlyGuard")(function* (settings: {
  readonly dev: boolean;
  readonly domain: string;
  readonly origin: string;
  readonly mail: string;
  readonly payments: string;
  readonly secrets: DeploymentInput;
}) {
  // A public domain with a loopback origin is not a local run: the origin only says where links point.
  const local =
    settings.dev &&
    settings.domain === "localhost" &&
    Option.exists(Schema.decodeOption(Schema.URLFromString)(settings.origin), (url) =>
      Array.contains(LOCAL_HOSTS, url.hostname),
    );
  const localOnly: ReadonlyArray<readonly [boolean, string]> = Array.appendAll(
    [
      [settings.mail === "print", "PRDDD_MAIL is print"],
      [settings.payments === "fixture", "PRDDD_PAYMENTS is fixture"],
    ],
    Array.map(SECRET_SETTINGS, (name) => {
      const value: unknown = settings.secrets[name];
      return [
        Predicate.isString(value) && String.startsWith(LOCAL_ONLY_PREFIX)(value),
        `${name} begins ${LOCAL_ONLY_PREFIX}`,
      ] as const;
    }),
  );
  const refused = local
    ? Option.none()
    : Array.findFirst(localOnly, ([isLocalOnly]) => isLocalOnly);
  return yield* Option.match(refused, {
    onNone: () => Effect.void,
    onSome: ([, what]) =>
      Effect.fail(
        new SettingsInvalid({
          message: `${what}, which is for a site on localhost or 127.0.0.1 only; PRDDD_DOMAIN is ${settings.domain} and PRDDD_ORIGIN is ${settings.origin}.`,
        }),
      ),
  });
});

/**
 * Decode the same settings before resource creation and at Worker start. Secret values stay out of diagnostics.
 * `dev: false` says the stack is being deployed, where the local-only settings are refused whatever the
 * origin; the Worker, which cannot tell, leaves it out and the guard goes by the origin alone.
 */
export const decodeDeployment = Effect.fn("decodeDeployment")(function* (
  raw: DeploymentInput,
  options: { readonly dev?: boolean } = {},
) {
  // Decode public fields individually so an invalid value can never print surrounding secret bindings.
  const fields = yield* Schema.decodeUnknownEffect(DeploymentFields)({
    PRDDD_DOMAIN: raw.PRDDD_DOMAIN,
    PRDDD_STAGE: raw.PRDDD_STAGE,
    PRDDD_AUTH: raw.PRDDD_AUTH,
    PRDDD_BILLING: raw.PRDDD_BILLING,
    PRDDD_SOCIAL_IMAGE: raw.PRDDD_SOCIAL_IMAGE,
    PRDDD_SUPPORT: raw.PRDDD_SUPPORT,
    PRDDD_ORIGIN: raw.PRDDD_ORIGIN,
    PRDDD_MAIL: raw.PRDDD_MAIL,
    PRDDD_PAYMENTS: raw.PRDDD_PAYMENTS,
  }).pipe(
    Effect.mapError(() => {
      const field = Array.findFirst(
        Struct.keys(DeploymentFields.fields),
        (key) => !Schema.is(DeploymentFields.fields[key])(raw[key]),
      );
      return new SettingsInvalid({
        message: `Invalid ${Option.getOrElse(field, () => "deployment setting")}.`,
      });
    }),
  );
  const origin = originFor(fields.PRDDD_DOMAIN, Option.fromUndefinedOr(fields.PRDDD_ORIGIN));
  const mail = Option.getOrElse(Option.fromUndefinedOr(fields.PRDDD_MAIL), () => "send" as const);
  const payments = Option.getOrElse(
    Option.fromUndefinedOr(fields.PRDDD_PAYMENTS),
    () => "stripe" as const,
  );
  yield* localOnlyGuard({
    dev: Option.getOrElse(Option.fromUndefinedOr(options.dev), () => true),
    domain: fields.PRDDD_DOMAIN,
    origin,
    mail,
    payments,
    secrets: raw,
  });
  const ways = yield* authWays(fields.PRDDD_AUTH);
  if (!presentSecret(raw.OPERATOR_TOKEN))
    return yield* new SettingsInvalid({ message: "OPERATOR_TOKEN is required." });
  // The token unlocks a full export of the deployment, so a short, guessable one is refused.
  if (String.length(raw.OPERATOR_TOKEN) < OPERATOR_TOKEN_MIN_LENGTH)
    return yield* new SettingsInvalid({
      message: `OPERATOR_TOKEN must be at least ${OPERATOR_TOKEN_MIN_LENGTH} characters. Generate one with openssl rand -base64 32.`,
    });
  if (
    HashSet.has(ways, "github") &&
    (!presentSecret(raw.GITHUB_CLIENT_ID) || !presentSecret(raw.GITHUB_CLIENT_SECRET))
  )
    return yield* new SettingsInvalid({
      message: "PRDDD_AUTH turns github on, but its client ID or secret is unset.",
    });
  if (
    HashSet.has(ways, "google") &&
    (!presentSecret(raw.GOOGLE_CLIENT_ID) || !presentSecret(raw.GOOGLE_CLIENT_SECRET))
  )
    return yield* new SettingsInvalid({
      message: "PRDDD_AUTH turns google on, but its client ID or secret is unset.",
    });
  if (HashSet.has(ways, "cloudflare") && !presentSecret(raw.PRDDD_CLOUDFLARE_CLIENT_ID))
    return yield* new SettingsInvalid({
      message: "PRDDD_AUTH turns cloudflare on, but PRDDD_CLOUDFLARE_CLIENT_ID is unset.",
    });
  // The fixture payments provider calls no one, so it needs no Stripe credential.
  if (
    fields.PRDDD_BILLING === "managed" &&
    payments === "stripe" &&
    (!presentSecret(raw.STRIPE_SECRET_KEY) || !presentSecret(raw.STRIPE_WEBHOOK_SECRET))
  )
    return yield* new SettingsInvalid({
      message: "Managed billing needs STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.",
    });
  const support = yield* Effect.fromOption(supportHref(fields.PRDDD_SUPPORT)).pipe(Effect.orDie);
  return {
    domain: fields.PRDDD_DOMAIN,
    origin,
    mail,
    payments,
    stage: fields.PRDDD_STAGE,
    ways,
    billing: fields.PRDDD_BILLING,
    socialImage: fields.PRDDD_SOCIAL_IMAGE,
    support,
    operatorToken: Redacted.make(raw.OPERATOR_TOKEN),
  };
});

/** Once Alchemy records a resource, preserve both an explicit name and its original automatic naming. */
export const resourceNameFor = (
  stage: Option.Option<string>,
  suffix: string,
  previous: Option.Option<string | undefined>,
) =>
  Option.match(previous, {
    onSome: (name) => name,
    onNone: () => Option.getOrUndefined(Option.map(stage, (prefix) => `${prefix}-cairn-${suffix}`)),
  });
