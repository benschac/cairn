import { Trace } from "@prddd/contract";
import { NodeRuntime } from "@effect/platform-node";
import { OpenTuiHost } from "@effect/ui-opentui";
import { Schema } from "effect";
import { readFileSync } from "node:fs";

import { WatchTui } from "./tui.ts";

/** Spike: `prd status --json > trace.json`, then `node --experimental-ffi src/watch/tui-main.ts trace.json`. */
const trace = Schema.decodeSync(Schema.fromJsonString(Trace))(
  readFileSync(process.argv[2] ?? "", "utf8"),
);

OpenTuiHost.run(WatchTui, { trace }).pipe(NodeRuntime.runMain);
