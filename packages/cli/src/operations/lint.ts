import { operations } from "@prddd/contract";
import { lint } from "@prddd/core/lint";
import { Array, Effect, Struct } from "effect";
import { loadConfig, loadManifest, loadPrd, loadSpec, loadSpecIndex } from "../workspace.ts";

const run = Effect.fn("lintOperation")(function* () {
  const prd = yield* loadPrd;
  const spec = yield* loadSpec;
  const manifest = yield* loadManifest.pipe(
    Effect.asSome,
    Effect.catchTag("MissingFile", () => Effect.succeedNone),
  );
  const config = yield* loadConfig;
  const index = yield* loadSpecIndex;
  const findings = lint(prd, spec, manifest, config, index);
  const errors = Array.length(Array.filter(findings, (finding) => finding.severity === "error"));
  return { findings, errors, warnings: Array.length(findings) - errors };
});

export const lintOperation = Struct.assign(operations.lint, { run });
