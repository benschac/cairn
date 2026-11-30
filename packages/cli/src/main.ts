#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Effect, Exit, Layer, Logger, MutableRef, Runtime } from "effect";
import { Command } from "effect/cli";

import { mcpInterrupted } from "./commands/mcp.ts";
import { prd } from "./commands/index.ts";
import { MainCheckout } from "./main-checkout.ts";
import { CLI_VERSION } from "./observability.ts";

// Logs go to stderr so stdout holds only what a command prints.
const logger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);

Command.run(prd, { version: CLI_VERSION }).pipe(
  Effect.provide(
    Layer.merge(logger, MainCheckout.layer()).pipe(Layer.provideMerge(NodeServices.layer)),
  ),
  NodeRuntime.runMain({
    teardown: (exit, done) =>
      MutableRef.get(mcpInterrupted) && Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
        ? done(0)
        : Runtime.defaultTeardown(exit, done),
  }),
);
