import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Record } from "effect";

import { schemaDocuments, staleFiles } from "../scripts/generate-schema.ts";

it.layer(NodeServices.layer)("the committed JSON Schemas", (t) => {
  t.effect("are what the contract generates now", () =>
    Effect.gen(function* () {
      const stale = yield* staleFiles;
      expect(stale).toEqual([]);
    }),
  );

  t.effect("cover the manifest, an event, the configuration and the hosted shapes", () =>
    Effect.sync(() => {
      expect(Record.keys(schemaDocuments)).toEqual([
        "operation-judge-input.schema.json",
        "operation-judge-output.schema.json",
        "operation-stats-input.schema.json",
        "operation-stats-output.schema.json",
        "operation-link-input.schema.json",
        "operation-link-output.schema.json",
        "operation-note-add-input.schema.json",
        "operation-note-add-output.schema.json",
        "operation-note-resolve-input.schema.json",
        "operation-note-resolve-output.schema.json",
        "operation-serve-start-input.schema.json",
        "operation-serve-start-output.schema.json",
        "operation-serve-stop-input.schema.json",
        "operation-serve-stop-output.schema.json",
        "operation-plan-input.schema.json",
        "operation-plan-output.schema.json",
        "operation-plan-continue-input.schema.json",
        "operation-plan-continue-output.schema.json",
        "operation-plan-accept-input.schema.json",
        "operation-plan-accept-output.schema.json",
        "operation-init-input.schema.json",
        "operation-init-output.schema.json",
        "operation-ids-input.schema.json",
        "operation-ids-output.schema.json",
        "operation-lint-input.schema.json",
        "operation-lint-output.schema.json",
        "operation-brief-input.schema.json",
        "operation-brief-output.schema.json",
        "operation-status-input.schema.json",
        "operation-status-output.schema.json",
        "operation-error.schema.json",
        "judgments.schema.json",
        "label.schema.json",
        "spec-index.schema.json",
        "trace.schema.json",
        "manifest.schema.json",
        "event.schema.json",
        "config.schema.json",
        "hosted-document.schema.json",
        "hosted-entitlements.schema.json",
        "hosted-error.schema.json",
        "hosted-plan-record.schema.json",
        "hosted-revision.schema.json",
        "hosted-room-message.schema.json",
        "hosted-save-input.schema.json",
        "hosted-thread.schema.json",
      ]);
      expect(
        Array.every(
          Record.values(schemaDocuments),
          (document) =>
            document.$schema === "https://json-schema.org/draft/2020-12/schema" &&
            !Record.has(document, "dialect") &&
            (Record.has(document, "type") || Record.has(document, "anyOf")),
        ),
      ).toBe(true);
    }),
  );
});
