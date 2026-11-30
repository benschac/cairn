import { Way, httpsHref, supportHref } from "@prddd/contract/hosted";
import { Array, Effect, HashSet, Option, Redacted, Schema, String, Struct } from "effect";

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
export const BillingMode = Schema.Literals(["managed", "off"]);
export const DeploymentFields = Schema.Struct({
  CAIRN_DOMAIN: Domain,
  CAIRN_STAGE: StageName,
  CAIRN_AUTH: Schema.String,
  CAIRN_BILLING: BillingMode,
  CAIRN_SOCIAL_IMAGE: Schema.String.check(
    Schema.makeFilter((s: string) => Option.isSome(httpsHref(s))),
  ),
  CAIRN_SUPPORT: Schema.String.check(
    Schema.makeFilter((s: string) => Option.isSome(supportHref(s))),
  ),
});
export type DeploymentInput = Record<keyof typeof DeploymentFields.Encoded, string> & {
  OPERATOR_TOKEN: unknown;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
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
        () => new SettingsInvalid({ message: `CAIRN_AUTH names ${name}, which is not a way in.` }),
      ),
    ),
  );
  if (Array.isReadonlyArrayEmpty(ways))
    return yield* new SettingsInvalid({ message: "CAIRN_AUTH names no way in." });
  return HashSet.fromIterable(ways);
});

/** The shortest OPERATOR_TOKEN a deployment accepts; `openssl rand -base64 32` prints 44 characters. */
export const OPERATOR_TOKEN_MIN_LENGTH = 32;

/** A secret is set when it has something other than whitespace: a blank one would fail at its first use. */
export const presentSecret = Schema.is(
  Schema.String.check(Schema.makeFilter((s: string) => String.isNonEmpty(String.trim(s)))),
);

/** Decode the same settings before resource creation and at Worker start. Secret values stay out of diagnostics. */
export const decodeDeployment = Effect.fn("decodeDeployment")(function* (raw: DeploymentInput) {
  // Decode public fields individually so an invalid value can never print surrounding secret bindings.
  const fields = yield* Schema.decodeUnknownEffect(DeploymentFields)({
    CAIRN_DOMAIN: raw.CAIRN_DOMAIN,
    CAIRN_STAGE: raw.CAIRN_STAGE,
    CAIRN_AUTH: raw.CAIRN_AUTH,
    CAIRN_BILLING: raw.CAIRN_BILLING,
    CAIRN_SOCIAL_IMAGE: raw.CAIRN_SOCIAL_IMAGE,
    CAIRN_SUPPORT: raw.CAIRN_SUPPORT,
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
  const ways = yield* authWays(fields.CAIRN_AUTH);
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
      message: "CAIRN_AUTH turns github on, but its client ID or secret is unset.",
    });
  if (
    HashSet.has(ways, "google") &&
    (!presentSecret(raw.GOOGLE_CLIENT_ID) || !presentSecret(raw.GOOGLE_CLIENT_SECRET))
  )
    return yield* new SettingsInvalid({
      message: "CAIRN_AUTH turns google on, but its client ID or secret is unset.",
    });
  if (
    fields.CAIRN_BILLING === "managed" &&
    (!presentSecret(raw.STRIPE_SECRET_KEY) || !presentSecret(raw.STRIPE_WEBHOOK_SECRET))
  )
    return yield* new SettingsInvalid({
      message: "Managed billing needs STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.",
    });
  const support = yield* Effect.fromOption(supportHref(fields.CAIRN_SUPPORT)).pipe(Effect.orDie);
  return {
    domain: fields.CAIRN_DOMAIN,
    stage: fields.CAIRN_STAGE,
    ways,
    billing: fields.CAIRN_BILLING,
    socialImage: fields.CAIRN_SOCIAL_IMAGE,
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
