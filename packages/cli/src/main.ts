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

const runtime = otlpLayer.pipe(Layer.provideMerge(environmentLayer));

const prd = Command.make("prd").pipe(
  Command.withDescription("Turn a markdown PRD into a spec and a stack of branches"),
  Command.withSubcommands([
    Command.provide(initCommand, runtime),
    doctorCommand,
    Command.provide(idsCommand, runtime),
    Command.provide(judgeCommand, runtime),
    Command.provide(linkCommand, runtime),
    Command.provide(lintCommand, runtime),
    Command.provide(noteCommand, runtime),
    Command.provide(planCommand, runtime),
    Command.provide(statusCommand, runtime),
    Command.provide(serveCommand, runtime),
    Command.provide(approveCommand, runtime),
  ]),
);

// Logs go to stderr so stdout holds only what a command prints.
const logger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);

Command.run(prd, { version: CLI_VERSION }).pipe(
  Effect.provide(
    Layer.merge(logger, MainCheckout.layer()).pipe(Layer.provideMerge(NodeServices.layer)),
  ),
  NodeRuntime.runMain,
);
