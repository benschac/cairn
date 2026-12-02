import { Slug } from "@prddd/contract";
import { Array, Schema } from "effect";

import { LOCAL_ONLY_PREFIX } from "./config.ts";
import { Plans } from "./plans.ts";

/**
 * The plans of a local run (the fixture of spec.hosted-launch.entitlements): the free limits, and one
 * paid plan, `team`, whose Stripe price is one no provider knows.
 */
const localPlans: Plans = {
  free: { guestsPerPrd: 5, members: 3, privatePrds: 3, prds: 3, publicPrds: null },
  graceDays: 7,
  paid: [
    {
      limits: { guestsPerPrd: 20, privatePrds: null, prds: null, publicPrds: null },
      name: Slug.make("team"),
      priceId: "price_local_team",
    },
  ],
};

/**
 * Every setting and secret `alchemy.run.ts` reads for a local run, so the stack starts with no env
 * file (see spec.hosted-launch.local-development.one-declaration). `origin` is the address the
 * Worker answers at. The two secrets are in the repo on purpose and protect nothing: `config.ts`
 * refuses them on any origin but `localhost` and `127.0.0.1`.
 *
 * `ways` are the providers turned on besides email, in the order the sign-in screen lists them.
 *
 * The Worker's port is not here: the runner passes it in `PRDDD_DEV_PORT`.
 */
export const localSettings = (origin: string, ways: ReadonlyArray<string> = []) => ({
  AUTH_SECRET: `${LOCAL_ONLY_PREFIX}auth-secret-that-signs-no-real-session`,
  PRDDD_AUTH: Array.join(Array.append(ways, "email"), ","),
  PRDDD_BILLING: "managed",
  PRDDD_DOMAIN: "localhost",
  PRDDD_MAIL: "print",
  PRDDD_ORIGIN: origin,
  PRDDD_PAYMENTS: "fixture",
  PRDDD_SOCIAL_IMAGE: "https://localhost/social.png",
  PRDDD_STAGE: "local",
  PRDDD_SUPPORT: "local@example.test",
  OPERATOR_TOKEN: `${LOCAL_ONLY_PREFIX}operator-token-that-protects-nothing`,
  PLANS: Schema.encodeSync(Schema.fromJsonString(Plans))(localPlans),
});
