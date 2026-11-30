import { expect, it } from "@effect/vitest";
import { Array, Effect, HashSet, Option, Redacted, Result, Struct } from "effect";
import { supportHref } from "@prddd/contract/hosted";
import { decodeDeployment, resourceNameFor, type DeploymentInput } from "../src/config.ts";

const local = {
  CAIRN_STAGE: "local",
  CAIRN_DOMAIN: "localhost",
  CAIRN_BILLING: "off",
  CAIRN_AUTH: "email",
  CAIRN_SOCIAL_IMAGE: "https://docs.example.test/social.png",
  CAIRN_SUPPORT: "ops@example.test",
  OPERATOR_TOKEN: "local-only-operator-token-for-config-tests",
  STRIPE_SECRET_KEY: "",
  STRIPE_WEBHOOK_SECRET: "",
  GITHUB_CLIENT_ID: "",
  GITHUB_CLIENT_SECRET: "",
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
};

it.effect(
  "decodes self-hosting without payment credentials and normalizes the support address",
  () =>
    Effect.gen(function* () {
      const settings = yield* decodeDeployment(local);
      expect(settings.billing).toBe("off");
      expect(settings.stage).toBe("local");
      expect(settings.domain).toBe("localhost");
      expect(settings.support).toBe("mailto:ops@example.test");
      expect(HashSet.has(settings.ways, "email")).toBe(true);
      expect(Redacted.value(settings.operatorToken)).toBe(local.OPERATOR_TOKEN);
      expect(supportHref("https://support.example.test")).toEqual(
        Option.some("https://support.example.test/"),
      );
    }),
);

it.effect(
  "rejects invalid public values and names a missing secret without printing its contents",
  () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<Partial<DeploymentInput>> = [
        { CAIRN_DOMAIN: "example.test/path" },
        { CAIRN_STAGE: "prod/other" },
        { CAIRN_SUPPORT: "javascript:alert(1)" },
        {
          CAIRN_SUPPORT:
            "https://operator:local-only-operator-token-for-config-tests@example.test/",
        },
        { CAIRN_SOCIAL_IMAGE: "http://example.test/img" },
        { CAIRN_AUTH: "google" },
        { CAIRN_AUTH: "password" },
        { CAIRN_AUTH: "" },
        { CAIRN_AUTH: " , " },
        { CAIRN_BILLING: "managed" },
        { OPERATOR_TOKEN: "" },
        { OPERATOR_TOKEN: "   " },
        { OPERATOR_TOKEN: "changeme" },
        { OPERATOR_TOKEN: "a-guessable-token-of-31-letters" },
        {
          CAIRN_BILLING: "managed",
          STRIPE_SECRET_KEY: " ",
          STRIPE_WEBHOOK_SECRET: "whsec_fixture",
        },
        { CAIRN_AUTH: "github", GITHUB_CLIENT_ID: "fixture", GITHUB_CLIENT_SECRET: "\t" },
        { OPERATOR_TOKEN: undefined },
      ];
      yield* Effect.forEach(cases, (override) =>
        Effect.gen(function* () {
          const result = yield* Effect.result(decodeDeployment({ ...local, ...override }));
          expect(Result.isFailure(result)).toBe(true);
          if (Result.isFailure(result))
            expect(result.failure.message).not.toContain(local.OPERATOR_TOKEN);
        }),
      );
      expect(
        Array.map(
          [
            "a@example.test\n",
            "https://u:p@example.test",
            "https:\\evil.test",
            "mailto:a@example.test?body=x",
          ],
          supportHref,
        ),
      ).toEqual(Array.replicate(Option.none(), 4));
    }),
);

it.effect("enabled providers require only the secrets they use", () =>
  Effect.gen(function* () {
    const settings = yield* decodeDeployment(
      Struct.assign(local, {
        CAIRN_DOMAIN: "cairn.example.test",
        CAIRN_AUTH: "github, email",
        CAIRN_BILLING: "managed",
        GITHUB_CLIENT_ID: "fixture",
        GITHUB_CLIENT_SECRET: "secret",
        STRIPE_SECRET_KEY: "sk_test_fixture",
        STRIPE_WEBHOOK_SECRET: "whsec_fixture",
      }),
    );
    expect(settings.billing).toBe("managed");
    expect(HashSet.has(settings.ways, "github")).toBe(true);
    expect(HashSet.has(settings.ways, "google")).toBe(false);
  }),
);

it("preserves Alchemy's existing name when an operator adds or removes CAIRN_STAGE", () => {
  const prod = Option.some("prod");
  expect(resourceNameFor(prod, "database", Option.none())).toBe("prod-cairn-database");
  expect(resourceNameFor(prod, "database", Option.some(undefined))).toBeUndefined();
  expect(resourceNameFor(Option.none(), "database", Option.some("prod-cairn-database"))).toBe(
    "prod-cairn-database",
  );
  expect(resourceNameFor(Option.none(), "database", Option.none())).toBeUndefined();
});
