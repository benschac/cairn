#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Logger } from "effect";
import { Command } from "effect/cli";

import { approveCommand } from "./commands/approve.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { idsCommand } from "./commands/ids.ts";
import { initCommand } from "./commands/init.ts";
import { linkCommand } from "./commands/link.ts";
import { judgeCommand } from "./commands/judge.ts";
import { lintCommand } from "./commands/lint.ts";
import { noteCommand } from "./commands/note.ts";
import { planCommand } from "./commands/plan.ts";
import { statusCommand } from "./commands/status.ts";
import { serveCommand } from "./serve.ts";
import { environmentLayer } from "./environment.ts";
import { MainCheckout } from "./main-checkout.ts";
import { CLI_VERSION, otlpLayer } from "./observability.ts";

const prd = Command.make("prd").pipe(
  Command.withDescription("Turn a markdown PRD into a spec and a stack of branches"),
  Command.withSubcommands([
    initCommand,
    doctorCommand,
    idsCommand,
    judgeCommand,
    linkCommand,
    lintCommand,
    noteCommand,
    planCommand,
    statusCommand,
    serveCommand,
    approveCommand,
  ]),
);

// Logs go to stderr so stdout holds only what a command prints.
const logger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);

Command.run(prd, { version: CLI_VERSION }).pipe(
  Effect.provide(
    // The tracer is provided around every command, so each span of a run reaches the endpoint, if one is set.
    Layer.mergeAll(logger, otlpLayer, MainCheckout.layer()).pipe(
      Layer.provideMerge(environmentLayer),
      Layer.provideMerge(NodeServices.layer),
    ),
  ),
  NodeRuntime.runMain,
);
