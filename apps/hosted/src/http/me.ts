import { CurrentUser, HostedApi } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Array, DateTime, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { PlanSettings, standingOf } from "../plans.ts";
import { grantsOf, membershipsOf } from "../d1/queries.ts";

/**
 * `GET /api/me`: the user; their workspaces, each with role and kind; and the documents they hold
 * grants on in workspaces they are not a member of, each with its workspace's name and nothing else
 * about that workspace.
 */
export const MeLive = HttpApiBuilder.group(HostedApi, "me", (handlers) =>
  Effect.gen(function* () {
    const sql = yield* D1Client.D1Client;
    const settings = yield* PlanSettings;
    return handlers.handle("me", () =>
      Effect.gen(function* () {
        const user = yield* CurrentUser;
        const memberships = yield* membershipsOf(user.id);
        const now = yield* DateTime.now;
        const grants = yield* grantsOf(user.id);
        return {
          sharedWithMe: Array.map(grants, (row) => ({
            access: row.access,
            id: row.id,
            title: row.title,
            workspaceName: row.workspace_name,
          })),
          user,
          workspaces: Array.map(memberships, (row) => ({
            createdAt: row.created_at,
            id: row.id,
            kind: row.kind,
            name: row.name,
            plan: standingOf(
              settings,
              row.plan === null ||
                row.status === null ||
                row.seats === null ||
                row.cancel_at_period_end === null
                ? null
                : {
                    plan: row.plan,
                    status: row.status,
                    grace_ends_at: row.grace_ends_at,
                    seats: row.seats,
                    cancel_at_period_end: row.cancel_at_period_end,
                  },
              now,
            ).plan,
            role: row.role,
          })),
        };
      }).pipe(
        Effect.provideService(D1Client.D1Client, sql),
        Effect.provideService(PlanSettings, settings),
        Effect.orDie,
      ),
    );
  }),
);
