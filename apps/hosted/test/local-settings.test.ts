import { expect, it } from "@effect/vitest";
import {
  Array,
  Effect,
  HashSet,
  Option,
  Record,
  Redacted,
  Result,
  Schema,
  String,
  Struct,
} from "effect";

import {
  decodeDeployment,
  LOCAL_ONLY_PREFIX,
  OPERATOR_TOKEN_MIN_LENGTH,
  type DeploymentInput,
} from "../src/config.ts";
import { localSettings } from "../src/local-settings.ts";
import { decodePlans } from "../src/plans.ts";

/** What the declaration reads for a provider's secret that a deployment leaves unset. */
const unsetProviders = {
  STRIPE_SECRET_KEY: "",
  STRIPE_WEBHOOK_SECRET: "",
  GITHUB_CLIENT_ID: "",
  GITHUB_CLIENT_SECRET: "",
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
};

/** The local settings and nothing else, which is all `alchemy dev` is given. */
const local = (origin: string): DeploymentInput =>
  Struct.assign(unsetProviders, localSettings(origin));

/** A deployment on a real domain that sets none of the settings this task adds. */
const deployed = {
  PRDDD_STAGE: "prod",
  PRDDD_DOMAIN: "prddd.example.test",
  PRDDD_AUTH: "email",
  PRDDD_BILLING: "off",
  PRDDD_SOCIAL_IMAGE: "https://prddd.example.test/social.png",
  PRDDD_SUPPORT: "ops@example.test",
  OPERATOR_TOKEN: "a-real-operator-token-of-more-than-32-characters",
  ...unsetProviders,
} satisfies DeploymentInput;

const failureOf = (input: DeploymentInput) =>
  Effect.result(decodeDeployment(input)).pipe(
    Effect.map((result) => Result.getFailure(result)),
    Effect.map(Option.map((error) => error.message)),
  );

/** A host that is not `localhost` or `127.0.0.1`, among them the ones that look like them. */
const RemoteHost = Schema.Literals([
  "example.com",
  "prddd.example.test",
  "10.0.0.1",
  "127.0.0.2",
  "localhost.example.com",
  "notlocalhost",
]);
const LocalHost = Schema.Literals(["localhost", "127.0.0.1"]);
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }));

/** Each secret `config.ts` refuses when it begins `local-only-`, away from a local origin. */
const SecretName = Schema.Literals([
  "AUTH_SECRET",
  "OPERATOR_TOKEN",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
]);

it.effect("localSettings decodes through config.ts with no other variable set", () =>
  Effect.gen(function* () {
    const settings = yield* decodeDeployment(local("http://localhost:4460"));
    expect(settings.origin).toBe("http://localhost:4460");
    expect(settings.domain).toBe("localhost");
    expect(settings.stage).toBe("local");
    expect(settings.billing).toBe("managed");
    expect(settings.mail).toBe("print");
    expect(settings.payments).toBe("fixture");
    expect(HashSet.has(settings.ways, "email")).toBe(true);
    expect(HashSet.size(settings.ways)).toBe(1);
  }),
);

it.effect.prop(
  "localSettings decodes for any port on localhost or 127.0.0.1, and the origin is the one given",
  [LocalHost, Port],
  ([host, port]) =>
    Effect.gen(function* () {
      const origin = `http://${host}:${port}`;
      const settings = yield* decodeDeployment(local(origin));
      expect(settings.origin).toBe(origin);
    }),
);

it.effect("localSettings carries the entitlements fixture, with the paid plan team", () =>
  Effect.gen(function* () {
    const plans = yield* decodePlans(localSettings("http://localhost:4460").PLANS);
    expect(Array.map(plans.paid, (plan) => [plan.name, plan.priceId])).toEqual([
      ["team", "price_local_team"],
    ]);
    expect(plans.free.members).toBeGreaterThan(0);
  }),
);

it("the operator token and the auth secret begin local-only-, and the operator token is long enough", () => {
  const settings = localSettings("http://localhost:4460");
  expect(String.startsWith(LOCAL_ONLY_PREFIX)(settings.OPERATOR_TOKEN)).toBe(true);
  expect(String.startsWith(LOCAL_ONLY_PREFIX)(settings.AUTH_SECRET)).toBe(true);
  expect(String.length(settings.OPERATOR_TOKEN)).toBeGreaterThanOrEqual(OPERATOR_TOKEN_MIN_LENGTH);
});

it.effect("a deployment that sets none of the new settings decodes with their defaults", () =>
  Effect.gen(function* () {
    const settings = yield* decodeDeployment(deployed);
    expect(settings.origin).toBe("https://prddd.example.test");
    expect(settings.mail).toBe("send");
    expect(settings.payments).toBe("stripe");
    expect(Redacted.value(settings.operatorToken)).toBe(deployed.OPERATOR_TOKEN);
  }),
);

it.effect.prop(
  "PRDDD_MAIL print and PRDDD_PAYMENTS fixture fail on any origin but localhost and 127.0.0.1, naming the setting",
  [RemoteHost, Port, Schema.Literals(["http", "https"])],
  ([host, port, scheme]) =>
    Effect.gen(function* () {
      const base = Struct.assign(deployed, { PRDDD_ORIGIN: `${scheme}://${host}:${port}` });
      const control = yield* failureOf(base);
      expect(control).toEqual(Option.none());
      const mail = yield* failureOf(Struct.assign(base, { PRDDD_MAIL: "print" }));
      expect(Option.exists(mail, String.includes("PRDDD_MAIL"))).toBe(true);
      const payments = yield* failureOf(Struct.assign(base, { PRDDD_PAYMENTS: "fixture" }));
      expect(Option.exists(payments, String.includes("PRDDD_PAYMENTS"))).toBe(true);
    }),
);

it.effect.prop(
  "a local-only- secret fails on any origin but localhost and 127.0.0.1, naming the setting and not the secret",
  [SecretName, RemoteHost],
  ([name, host]) =>
    Effect.gen(function* () {
      const secret = `${LOCAL_ONLY_PREFIX}a-secret-that-must-not-be-printed`;
      const message = yield* failureOf(
        Struct.assign(
          Struct.assign(deployed, { PRDDD_ORIGIN: `https://${host}` }),
          Record.singleton(name, secret),
        ),
      );
      expect(Option.exists(message, String.includes(name))).toBe(true);
      expect(Option.exists(message, String.includes(secret))).toBe(false);
    }),
);

it.effect("the spec's three cases fail with PRDDD_ORIGIN https://example.com", () =>
  Effect.gen(function* () {
    const origin = "https://example.com";
    const cases = [
      ["PRDDD_MAIL", { PRDDD_MAIL: "print" }],
      ["PRDDD_PAYMENTS", { PRDDD_PAYMENTS: "fixture" }],
      ["OPERATOR_TOKEN", { OPERATOR_TOKEN: `${LOCAL_ONLY_PREFIX}operator-token-of-32-characters` }],
    ] as const;
    yield* Effect.forEach(cases, ([name, override]) =>
      failureOf(Struct.assign(deployed, { PRDDD_ORIGIN: origin, ...override })).pipe(
        Effect.map((message) => expect(Option.exists(message, String.includes(name))).toBe(true)),
      ),
    );
    // The local settings as they are fail too.
    const everything = yield* failureOf(local(origin));
    expect(Option.isSome(everything)).toBe(true);
  }),
);

it.effect.prop(
  "the same settings decode when the origin is localhost or 127.0.0.1",
  [LocalHost, Port, SecretName],
  ([host, port, name]) =>
    Effect.gen(function* () {
      const secret = `${LOCAL_ONLY_PREFIX}a-secret-that-only-a-local-run-has`;
      const message = yield* failureOf(
        Struct.assign(
          Struct.assign(deployed, {
            PRDDD_DOMAIN: "localhost",
            PRDDD_ORIGIN: `http://${host}:${port}`,
            PRDDD_MAIL: "print",
            PRDDD_PAYMENTS: "fixture",
          }),
          Record.singleton(name, secret),
        ),
      );
      expect(message).toEqual(Option.none());
    }),
);

it.effect.prop(
  "a public PRDDD_DOMAIN with a loopback PRDDD_ORIGIN is not a local run: the local-only settings fail",
  [LocalHost, Port, SecretName],
  ([host, port, name]) =>
    Effect.gen(function* () {
      const message = yield* failureOf(
        Struct.assign(
          Struct.assign(deployed, { PRDDD_ORIGIN: `http://${host}:${port}`, PRDDD_MAIL: "print" }),
          Record.singleton(name, `${LOCAL_ONLY_PREFIX}a-secret-that-only-a-local-run-has`),
        ),
      );
      expect(Option.isSome(message)).toBe(true);
    }),
);

it.effect("the local settings are refused when the stack is deployed, whatever the origin", () =>
  Effect.gen(function* () {
    const settings = local("http://localhost:4460");
    const deploying = yield* Effect.result(decodeDeployment(settings, { dev: false }));
    expect(Result.isFailure(deploying)).toBe(true);
    const running = yield* Effect.result(decodeDeployment(settings, { dev: true }));
    expect(Result.isSuccess(running)).toBe(true);
    // The Worker decodes without knowing which: the origin decides.
    const worker = yield* Effect.result(decodeDeployment(settings));
    expect(Result.isSuccess(worker)).toBe(true);
  }),
);

it.effect("an origin is not required to be spelled the way a URL prints it", () =>
  Effect.gen(function* () {
    // The default port, which `URL.origin` leaves out.
    const port80 = yield* decodeDeployment(local("http://localhost:80"));
    expect(port80.origin).toBe("http://localhost:80");
    // A mixed-case domain, which `Domain` accepts and the default origin repeats.
    const mixed = yield* decodeDeployment(
      Struct.assign(deployed, { PRDDD_DOMAIN: "Prddd.Example.test" }),
    );
    expect(mixed.origin).toBe("https://Prddd.Example.test");
  }),
);

it.effect("an origin that is not a bare http or https origin is refused", () =>
  Effect.gen(function* () {
    const origins = [
      "prddd.example.test",
      "https://prddd.example.test/path",
      "https://prddd.example.test/",
      "javascript:alert(1)",
      "ftp://prddd.example.test",
      "https://user:pass@prddd.example.test",
    ];
    yield* Effect.forEach(origins, (origin) =>
      failureOf(Struct.assign(deployed, { PRDDD_ORIGIN: origin })).pipe(
        Effect.map((message) => expect(message).toEqual(Option.some("Invalid PRDDD_ORIGIN."))),
      ),
    );
  }),
);
