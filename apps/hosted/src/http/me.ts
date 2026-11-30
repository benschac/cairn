import { CurrentUser, HostedApi } from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Array, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { PlanSettings, planOfWorkspace } from "../plans.ts";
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
        const grants = yield* grantsOf(user.id);
        return {
          sharedWithMe: Array.map(grants, (row) => ({
            access: row.access,
            id: row.id,
            title: row.title,
            workspaceName: row.workspace_name,
          })),
          user,
          workspaces: yield* Effect.forEach(memberships, (row) =>
            Effect.map(planOfWorkspace(row.id), ({ plan }) => ({
              createdAt: row.created_at,
              id: row.id,
              kind: row.kind,
              name: row.name,
              plan,
              role: row.role,
            })),
          ),
        };
      }).pipe(
        Effect.provideService(D1Client.D1Client, sql),
        Effect.provideService(PlanSettings, settings),
        Effect.orDie,
      ),
    );
  }),
);
