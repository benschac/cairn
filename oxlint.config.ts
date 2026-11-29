import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { defineConfig } from "oxlint";

const fromCore = createRequire(new URL("packages/core/package.json", import.meta.url));

// Ports inside, adapters outside: core and contract take plain values and do no IO
// (spec.package-layout). A job that needs disk, git, a socket or a model is a Context.Service
// declared here and implemented in packages/cli, which supplies it as a Layer. The rat-stack
// page behind the rule: .agent_sources/ratstack/docs.txt, /lore/hexagonal-architecture.
const PORT =
  "Fix: declare a Context.Service for the job in core and implement it in packages/cli, which provides the Layer.";
// The orchestrator entry uses two Node IO modules. Its override permits only the operations it needs.
const NODE_IO =
  "cluster|dgram|dns|http|http2|https|net|os|process|readline|sqlite|tls|worker_threads";
const insideImports = ({ contract = false, nodeEntry = false, hostedDeclaration = "" } = {}) => ({
  paths: [
    {
      name: "node:fs",
      ...(nodeEntry
        ? {
            allowImportNames: [
              "closeSync",
              "constants",
              "fstatSync",
              "openSync",
              "readSync",
              "writeSync",
            ],
          }
        : {}),
      message: `Only the orchestrator entry appends events using synchronous file operations. ${PORT}`,
    },
    {
      name: "node:child_process",
      ...(nodeEntry ? { allowImportNames: ["execFileSync"] } : {}),
      message: `Only the orchestrator entry looks up the common git directory. ${PORT}`,
    },
    {
      name: "effect",
      importNames: ["FileSystem", "Stdio", "Terminal"],
      message: `FileSystem, Stdio and Terminal are IO; core and contract take plain values. ${PORT}`,
    },
    {
      name: "effect/http",
      ...(hostedDeclaration === "errors"
        ? { allowImportNames: ["HttpServerRespondable", "HttpServerResponse"] }
        : {}),
      message: `Only a hosted error declares how to render its response. ${PORT}`,
    },
    {
      name: "effect/http-api",
      ...(hostedDeclaration === "api"
        ? { allowImportNames: ["HttpApi", "HttpApiEndpoint", "HttpApiGroup", "HttpApiMiddleware"] }
        : {}),
      message: `Only the hosted API declares HTTP endpoints and middleware services. ${PORT}`,
    },
  ],
  patterns: [
    {
      regex: contract
        ? "^(@prddd/contract/js$|([.]{1,2}/)+((packages/)?contract/src/|src/)?js([.][jt]s)?$)"
        : "^(@prddd/contract/js$|([.]{1,2}/)+(packages/)?contract/src/js([.][jt]s)?$)",
      message: "The Node entry is for orchestrators. Import shared schemas from @prddd/contract.",
    },
    {
      regex: `^(node:)?(${NODE_IO})(/|$)|^(child_process|fs)(/|$)|^node:(child_process|fs)/`,
      message: `Node IO in core or contract, which take plain values. ${PORT}`,
    },
    {
      regex: "^@effect/(platform|sql|ai)-",
      message: `A provider package is an adapter, so it lives in packages/cli. ${PORT}`,
    },
    {
      regex:
        "^effect/((http|http-api)/|(FileSystem|Stdio|Terminal|cli|cluster|net|persistence|process|rpc|socket|sql|workers|workflow)(/|$))",
      message: `An Effect transport or IO module is an adapter, so it lives in packages/cli. ${PORT}`,
    },
    {
      regex: "^(@prddd/(cli|hosted|viewer|site)(/|$)|(\\.\\./)+(packages/)?(cli|apps)/)",
      message:
        "core and contract sit below the CLI and the apps. Fix: move the shared piece down into core or contract.",
    },
    ...(contract
      ? [
          {
            regex: "^(@prddd/core(/|$)|(\\.\\./)+(packages/)?core/)",
            message:
              "contract sits below core. Fix: move the schema into packages/contract and import it from core.",
          },
        ]
      : []),
  ],
});

export default defineConfig({
  categories: {
    correctness: "error",
    perf: "error",
    suspicious: "error",
  },
  ignorePatterns: [
    "**/dist/**",
    "**/node_modules/**",
    ".claude/**",
    ".agent_sources/**",
    ".agents/skills/**",
  ],
  // lint/effect-core-plugin.mjs: the Effect core module rules (core/*), see AGENTS.md.
  jsPlugins: [
    fromCore.resolve("@xstate/effect/oxlint"),
    fileURLToPath(new URL("lint/effect-core-plugin.mjs", import.meta.url)),
  ],
  options: {
    typeAware: true,
  },
  overrides: [
    {
      files: ["packages/core/src/**"],
      rules: { "no-restricted-imports": ["error", insideImports()] },
    },
    {
      files: ["packages/contract/src/**"],
      rules: { "no-restricted-imports": ["error", insideImports({ contract: true })] },
    },
    // The shared hosted contract declares its endpoints and how NotFound renders (spec.hosted-launch.hosted-contract).
    {
      files: ["packages/contract/src/hosted/api.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          insideImports({ contract: true, hostedDeclaration: "api" }),
        ],
      },
    },
    {
      files: ["packages/contract/src/hosted/errors.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          insideImports({ contract: true, hostedDeclaration: "errors" }),
        ],
      },
    },
    // The plain JS entry for orchestrators appends events and locates .cairn (spec.contract).
    {
      files: ["packages/contract/src/js.ts"],
      rules: {
        "no-restricted-imports": ["error", insideImports({ contract: true, nodeEntry: true })],
      },
    },
  ],
  plugins: ["typescript", "unicorn", "oxc", "import", "promise", "vitest"],
  rules: {
    "core/no-array-spread": "error",
    "core/no-length-check": "error",
    "core/no-native-collection": "error",
    "core/no-native-loop": "error",
    "core/no-native-sort": "error",
    "core/no-nested-effect-callbacks": "error",
    "core/no-set-dedupe": "error",
    "core/no-switch": "error",
    "core/no-typeof-check": "error",
    "core/no-yield-in-loop": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-non-null-assertion": "error",
    "vitest/no-standalone-expect": "off",
    "xstate-effect/no-inline-effect": "error",
  },
});
