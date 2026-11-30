import { HostedApi, Way } from "@prddd/contract/hosted";
import { Array, Effect, HashSet } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { AccountSettings } from "../auth.ts";

/**
 * `GET /api/sign-in-ways`: the ways in `PRDDD_AUTH` turned on, in the order of `Way`. It asks for no
 * sign-in, since the person asking is at the sign-in screen, and holds nothing private.
 */
export const SignInLive = HttpApiBuilder.group(HostedApi, "signIn", (handlers) =>
  Effect.gen(function* () {
    const settings = yield* AccountSettings;
    return handlers.handle("ways", () =>
      Effect.succeed({
        ways: Array.filter(Way.literals, (way) => HashSet.has(settings.ways, way)),
      }),
    );
  }),
);
