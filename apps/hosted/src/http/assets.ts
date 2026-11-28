import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { HostedEnv } from "../env.ts";

/**
 * A `GET` that no other route claims is the viewer's: the asset layer answers a browser's page
 * load itself (see `viewerAssets`), and a request it hands to the Worker, such as a `fetch` call, gets
 * the same answer from the `ASSETS` binding: the file, or the viewer's page.
 * `/api/*` is claimed by `UnknownApiRoute` and the API, which are more specific than this.
 */
export const ViewerAssetsRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const { ASSETS } = yield* HostedEnv;
    yield* router.add(
      "GET",
      "/*",
      Effect.gen(function* () {
        const incoming = yield* HttpServerRequest.HttpServerRequest;
        const request = yield* HttpServerRequest.toWeb(incoming);
        const response = yield* Effect.promise(() => ASSETS.fetch(request));
        return HttpServerResponse.fromWeb(response);
      }).pipe(Effect.orDie),
    );
  }),
);
