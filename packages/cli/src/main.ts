#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Logger } from "effect";
import { Command } from "effect/cli";

import { prd } from "./commands/index.ts";
import { MainCheckout } from "./main-checkout.ts";
import { CLI_VERSION } from "./observability.ts";

// Logs go to stderr so stdout holds only what a command prints.
const logger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);

Command.run(prd, { version: CLI_VERSION }).pipe(
  Effect.provide(
    Layer.merge(logger, MainCheckout.layer()).pipe(Layer.provideMerge(NodeServices.layer)),
  ),
  NodeRuntime.runMain,
);
