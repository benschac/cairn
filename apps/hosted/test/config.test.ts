import { expect, it } from "@effect/vitest";
import { Array, ConfigProvider, Effect, HashSet, Option, Redacted, Result, Struct } from "effect";
import { supportHref } from "@prddd/contract/hosted";
import {
  decodeDeployment,
  deployStage,
  resourceNameFor,
  type DeploymentInput,
} from "../src/config.ts";

const local = {
  PRDDD_STAGE: "local",
  PRDDD_DOMAIN: "localhost",
  PRDDD_BILLING: "off",
  PRDDD_AUTH: "email",
  PRDDD_SOCIAL_IMAGE: "https://docs.example.test/social.png",
  PRDDD_SUPPORT: "ops@example.test",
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
        { PRDDD_DOMAIN: "example.test/path" },
        { PRDDD_STAGE: "prod/other" },
        { PRDDD_SUPPORT: "javascript:alert(1)" },
        {
          PRDDD_SUPPORT:
            "https://operator:local-only-operator-token-for-config-tests@example.test/",
        },
        { PRDDD_SOCIAL_IMAGE: "http://example.test/img" },
        { PRDDD_AUTH: "google" },
        { PRDDD_AUTH: "password" },
        { PRDDD_AUTH: "" },
        { PRDDD_AUTH: " , " },
        { PRDDD_BILLING: "managed" },
        { OPERATOR_TOKEN: "" },
        { OPERATOR_TOKEN: "   " },
        { OPERATOR_TOKEN: "changeme" },
        { OPERATOR_TOKEN: "a-guessable-token-of-31-letters" },
        {
          PRDDD_BILLING: "managed",
          STRIPE_SECRET_KEY: " ",
          STRIPE_WEBHOOK_SECRET: "whsec_fixture",
        },
        { PRDDD_AUTH: "github", GITHUB_CLIENT_ID: "fixture", GITHUB_CLIENT_SECRET: "\t" },
        { PRDDD_AUTH: "cloudflare" },
        { PRDDD_AUTH: "cloudflare", PRDDD_CLOUDFLARE_CLIENT_ID: " " },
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
        PRDDD_DOMAIN: "prddd.example.test",
        // A local-only token is refused on a real domain.
        OPERATOR_TOKEN: "a-real-operator-token-of-more-than-32-characters",
        PRDDD_AUTH: "github, email",
        PRDDD_BILLING: "managed",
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

it.effect("Cloudflare is a way in with a client ID and no secret", () =>
  Effect.gen(function* () {
    const settings = yield* decodeDeployment(
      Struct.assign(local, {
        PRDDD_AUTH: "cloudflare",
        PRDDD_CLOUDFLARE_CLIENT_ID: "a-public-cloudflare-client",
      }),
    );
    expect(Array.fromIterable(settings.ways)).toEqual(["cloudflare"]);
    const missing = yield* Effect.flip(
      decodeDeployment(Struct.assign(local, { PRDDD_AUTH: "cloudflare" })),
    );
    expect(missing.message).toBe(
      "PRDDD_AUTH turns cloudflare on, but PRDDD_CLOUDFLARE_CLIENT_ID is unset.",
    );
  }),
);

it("preserves Alchemy's existing name when an operator adds or removes PRDDD_STAGE", () => {
  const prod = Option.some("prod");
  expect(resourceNameFor(prod, "database", Option.none())).toBe("prod-cairn-database");
  expect(resourceNameFor(prod, "database", Option.some(undefined))).toBeUndefined();
  expect(resourceNameFor(Option.none(), "database", Option.some("prod-cairn-database"))).toBe(
    "prod-cairn-database",
  );
  expect(resourceNameFor(Option.none(), "database", Option.none())).toBeUndefined();
});

// The package scripts pass `--stage "${PRDDD_STAGE:-prod}"`, so a shell that sets neither variable deploys to prod.
const scriptStage = (env: Record<string, string>) =>
  deployStage(env["PRDDD_STAGE"] ?? "prod").parse(ConfigProvider.fromUnknown(env));

it.effect("refuses the retired CAIRN_STAGE before a deploy falls back to prod", () =>
  Effect.gen(function* () {
    const stale = yield* Effect.flip(scriptStage({ CAIRN_STAGE: "staging" }));
    expect(stale.message).toContain("CAIRN_STAGE was renamed PRDDD_STAGE");
    const unset = yield* scriptStage({});
    expect(unset).toBe("prod");
    const named = yield* scriptStage({ PRDDD_STAGE: "staging" });
    expect(named).toBe("staging");
    const both = yield* scriptStage({ PRDDD_STAGE: "staging", CAIRN_STAGE: "other" });
    expect(both).toBe("staging");
    const mismatch = yield* Effect.flip(
      deployStage("prod").parse(ConfigProvider.fromUnknown({ PRDDD_STAGE: "staging" })),
    );
    expect(mismatch.message).toContain("PRDDD_STAGE must match the Alchemy --stage.");
  }),
);
