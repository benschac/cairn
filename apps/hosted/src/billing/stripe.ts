import { Stripe } from "stripe";
import { Context, Effect, Layer, String } from "effect";
import { HostedEnv } from "../env.ts";

/** Inject a configured SDK in local fixture tests. Production uses fetch and Web Crypto. */
export class BillingStripe extends Context.Service<
  BillingStripe,
  {
    client: () => Stripe;
    signingSecret: string;
    /** Set by the fixture provider (`fixture.ts`): checkout applies the plan at once and no Stripe call is made. */
    fixture?: true;
  }
>()("@prddd/hosted/BillingStripe") {
  static readonly layer = Layer.effect(
    BillingStripe,
    Effect.gen(function* () {
      const env = yield* HostedEnv;
      return BillingStripe.of({
        client: () => {
          if (
            String.isEmpty(String.trim(env.STRIPE_SECRET_KEY)) ||
            String.isEmpty(String.trim(env.STRIPE_WEBHOOK_SECRET))
          )
            throw new Error("Stripe billing is not configured");
          return new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() });
        },
        signingSecret: env.STRIPE_WEBHOOK_SECRET,
      });
    }),
  );
}
