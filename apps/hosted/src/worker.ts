import { env } from "cloudflare:workers";
import { Console, Effect, Layer, ManagedRuntime } from "effect";
import { HttpRouter } from "effect/http";

import type { WorkerEnv } from "../alchemy.run.ts";
import { AccountSettings } from "./auth.ts";
import { expireInvitations } from "./invitations.ts";
import { HostedEnv } from "./env.ts";
import { ReportedFailures } from "./http/reported-failures.ts";
import { Routes } from "./http/routes.ts";
import { backfillDocumentLinks } from "./d1/links.ts";
import { backfillPublicSearch } from "./d1/search.ts";
import { sweepRestores } from "./backup/restore.ts";
import { countPendingRevocations, retryRevocations } from "./revocation.ts";
import { Mailer } from "./mailer.ts";

// The runtime calls `fetch` and `scheduled` outside any fiber. Their services are built once per
// isolate, from the bindings, at module scope: a fiber started inside `fetch` would keep that
// request's async context (see `HttpRouter.toWebHandler`). Both handlers share one build through the
// memo map, and neither context holds the build's `Scope`: each request and each cron tick runs in a
// scope of its own, released when it ends.
const bindings = HostedEnv.layer(env);
const services = Layer.mergeAll(
  bindings,
  ReportedFailures,
  AccountSettings.layer.pipe(Layer.provide(bindings)),
  Mailer.layer.pipe(Layer.provide(bindings)),
);
const memoMap = Layer.makeMemoMapUnsafe();
const web = HttpRouter.toWebHandler(Routes.pipe(Layer.provide(services)), { memoMap });
const runtime = ManagedRuntime.make(services, { memoMap });

// The Durable Object class the Worker hosts: `alchemy.run.ts` binds it as `ROOMS`.
export { PrdRoom } from "./room/room.ts";

export default {
  fetch: (request) => web.handler(request),
  scheduled: (_controller, _env, context) => {
    context.waitUntil(
      runtime.runPromise(
        Effect.scoped(
          Effect.all(
            // The sweep runs last: a failure of it stops nothing that serves readers.
            [
              // One line per tick, so a person running `pnpm dev:hosted` sees the schedule run.
              countPendingRevocations.pipe(
                Effect.flatMap((pending) =>
                  Console.log(`scheduled: ${pending} pending revocations`),
                ),
                // A failed count is only a missing log line: it never holds back the jobs below.
                Effect.catch(() => Console.log("scheduled: could not count pending revocations")),
              ),
              retryRevocations,
              backfillPublicSearch,
              backfillDocumentLinks,
              expireInvitations,
              sweepRestores(env),
            ],
            {
              discard: true,
            },
          ),
        ),
      ),
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
