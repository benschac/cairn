import {
  Document,
  GateApproval,
  PlanRecord,
  RevisionBody,
  RoomSnapshot,
} from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Schema, String } from "effect";
import { address, answerOf, migrate, post, send, signIn, origin, web } from "./hosted-fixture.ts";
import { snapshot } from "./plan-fixture.ts";
it.effect(
  "approves only a waiting gate as a person and records the precise inputs through a later edit",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("approval"));
      const workspace = "/api/workspaces/" + owner.workspaceId;
      const doc = (yield* post(
        workspace + "/documents",
        { title: "Gate inputs", clientId: "new" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Document)))).body;
      const base = "/api/documents/" + doc.id;
      const endpoint = base + "/tasks/t1/approve";
      const approve = () => post(endpoint, { clientId: "gate" }, owner.cookie);
      expect((yield* approve()).status).toBe(409);
      const gate = { required: true, reasons: ["tag:human"] };
      const head = String.repeat(40)("b");
      const task = {
        branch: "demo/01-build",
        dependsOn: [],
        files: [],
        humanGate: gate,
        id: "t1",
        model: "builder",
        parent: null,
        prdSections: ["prd.goal"],
        reasoning: "high",
        sessions: [],
        specSections: ["spec.goal"],
        status: "blocked_on_human",
        title: "Build",
        worktree: null,
        commits: Array.map([head, String.repeat(40)("a")], (sha) => ({
          sha,
          files: [],
          parents: sha === head ? [String.repeat(40)("a")] : [],
          sections: [],
          session: null,
          subject: "Work",
        })),
        events: [],
        gate,
        waiting: true,
      };
      yield* post(
        base + "/plan",
        {
          clientId: "running",
          manifestHash: String.repeat(64)("a"),
          source: null,
          snapshot: { ...snapshot, tasks: [{ ...task, status: "running" }] },
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(PlanRecord)));
      expect((yield* approve()).status).toBe(409);
      const plan = yield* post(
        base + "/plan",
        {
          clientId: "waiting",
          manifestHash: String.repeat(64)("a"),
          source: null,
          snapshot: { ...snapshot, tasks: [task] },
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(PlanRecord)));
      const {
        body: { token },
      } = yield* post(
        workspace + "/agents",
        { name: "Agent", scope: { documents: [doc.id], actions: ["read"] } },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(Schema.Struct({ token: Schema.String }))));
      const response = yield* Effect.promise(() =>
        web.handler(
          new Request(origin + endpoint, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer " + token },
            body: '{"clientId":"agent"}',
          }),
        ),
      );
      expect(response.status).toBe(403);
      const result = (yield* approve().pipe(Effect.flatMap(answerOf(GateApproval)))).body;
      expect(result.inputs).toEqual({
        prdRevision: doc.current.prd,
        specRevision: null,
        plan: plan.body.id,
        head,
      });
      expect(result.by.principal).toEqual({ kind: "user", userId: owner.userId });
      const edit = (yield* post(
        base + "/revisions",
        { kind: "prd", base: doc.current.prd, markdown: "# Changed", clientId: "edit" },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)))).body;
      expect(edit.id).not.toBe(result.inputs.prdRevision);
      expect((yield* approve().pipe(Effect.flatMap(answerOf(GateApproval)))).body).toEqual(result);
      const latest = (yield* post(endpoint, { clientId: "after-edit" }, owner.cookie).pipe(
        Effect.flatMap(answerOf(GateApproval)),
      )).body;
      expect(latest.inputs.prdRevision).toBe(edit.id);
      const state = yield* send(base + "/state", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(RoomSnapshot)),
      );
      expect(state.body.approvals).toEqual([latest]);
    }),
);
