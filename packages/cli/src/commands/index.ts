import { Layer } from "effect";
import { Command } from "effect/cli";
import { adminCommand } from "./admin.ts";
import { approveCommand } from "./approve.ts";
import { briefCommand } from "./brief.ts";
import { connectCommand } from "./connect.ts";
import { doctorCommand } from "./doctor.ts";
import { idsCommand } from "./ids.ts";
import { initCommand } from "./init.ts";
import { linkCommand } from "./link.ts";
import { judgeCommand } from "./judge.ts";
import { labelCommand } from "./label.ts";
import { labelsCommand } from "./labels.ts";
import { mcpCommand } from "./mcp.ts";
import { lintCommand } from "./lint.ts";
import { noteCommand } from "./note.ts";
import { planCommand } from "./plan.ts";
import { sessionCommand } from "./session.ts";
import { statsCommand } from "./stats.ts";
import { statusCommand } from "./status.ts";
import { watchCommand } from "./watch.ts";
import { serveCommand } from "../serve.ts";
import { environmentLayer } from "../environment.ts";
import { otlpLayer } from "../observability.ts";

const runtime = otlpLayer.pipe(Layer.provideMerge(environmentLayer));

export const commands = [
  Command.provide(initCommand, runtime),
  adminCommand,
  connectCommand,
  doctorCommand,
  Command.provide(briefCommand, runtime),
  Command.provide(idsCommand, runtime),
  Command.provide(judgeCommand, runtime),
  Command.provide(labelCommand, runtime),
  Command.provide(labelsCommand, runtime),
  Command.provide(linkCommand, runtime),
  Command.provide(lintCommand, runtime),
  Command.provide(mcpCommand, runtime),
  Command.provide(noteCommand, runtime),
  Command.provide(planCommand, runtime),
  Command.provide(sessionCommand, runtime),
  Command.provide(statsCommand, runtime),
  Command.provide(statusCommand, runtime),
  // Not under `runtime`: a refusal must come before anything is read, so the command provides
  // `environmentLayer` itself once it has a terminal.
  watchCommand,
  Command.provide(serveCommand, runtime),
  Command.provide(approveCommand, runtime),
] as const;

export const prd = Command.make("prd").pipe(
  Command.withDescription("Turn a markdown PRD into a spec and a stack of branches"),
  Command.withSubcommands(commands),
);
