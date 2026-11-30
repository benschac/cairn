// Where one git worktree keeps its local hosted stack and which ports it listens on (see
// spec.hosted-launch.local-development.worktrees-and-agents). The plan reads nothing from the
// machine: the caller says which ports are free, so a test passes a pure function and
// `pnpm dev:hosted` passes a probe.

import { createHash } from "node:crypto";
import { join } from "node:path";

import { Array, Boolean, Effect, HashSet, Number, Option, Schema } from "effect";

/** The first port of the first block. */
export const FIRST_PORT = 4400;

/** How many ports a block holds: `web` and `worker`, and the rest for the local runtime. */
export const BLOCK_SIZE = 10;

/** How many blocks there are; the ports end at `FIRST_PORT + BLOCK_SIZE * BLOCKS - 1`. */
export const BLOCKS = 400;

/**
 * The ports in the range that browsers and Node's `fetch` refuse to connect to (the Fetch
 * standard's "bad ports"). A block holding one is skipped, so the printed address always opens.
 */
export const REFUSED_PORTS = HashSet.make(
  5060,
  5061,
  6000,
  6566,
  6665,
  6666,
  6667,
  6668,
  6669,
  6679,
  6697,
);

/** The ports of one worktree's stack. `worker` is what `localRunner` takes. */
export interface LocalPorts {
  readonly web: number;
  readonly worker: number;
}

export interface LocalPlan {
  readonly dataDir: string;
  readonly ports: LocalPorts;
}

/** Whether nothing listens on a port. */
export type IsFree = (port: number) => Effect.Effect<boolean>;

export class NoFreePorts extends Schema.TaggedError<
  NoFreePorts,
  { readonly brand: unique symbol }
>()("NoFreePorts", {
  root: Schema.String,
  tried: Schema.Int,
}) {
  override get message() {
    return `no free block of ${BLOCK_SIZE} ports between ${FIRST_PORT} and ${FIRST_PORT + BLOCK_SIZE * BLOCKS - 1} for ${this.root}: ${this.tried} blocks tried, each with a port taken`;
  }
}

/** The block a root starts from: the first two bytes of the SHA-256 of its path, modulo 400. */
const startBlockOf = (root: string) => {
  const digest = createHash("sha256").update(root).digest();
  return Number.remainder(digest.readUInt16BE(0), BLOCKS);
};

const portsOf = (block: number) =>
  Array.makeBy(BLOCK_SIZE, (offset) => FIRST_PORT + BLOCK_SIZE * block + offset);

/**
 * Plans the data directory and ports of the stack for a checkout at `root`, an absolute path.
 *
 * A block counts as taken when any of its ten ports is, not only `web` and `worker`: the other
 * eight belong to the stack's local runtime, and another stack starting there would collide. A
 * block holding a port in `REFUSED_PORTS` counts as taken too.
 */
export const localPlanOf = (
  root: string,
  isFree: IsFree,
): Effect.Effect<LocalPlan, NoFreePorts> => {
  const start = startBlockOf(root);
  const blocks = Array.makeBy(BLOCKS, (step) => Number.remainder(start + step, BLOCKS));
  return Effect.findFirst(blocks, (block) =>
    // Stops at the first taken port, so a taken block costs one probe, not ten.
    Effect.findFirst(portsOf(block), (port) =>
      Effect.map(isFree(port), (free) =>
        Boolean.or(Boolean.not(free), HashSet.has(REFUSED_PORTS, port)),
      ),
    ).pipe(Effect.map(Option.isNone)),
  ).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new NoFreePorts({ root, tried: BLOCKS })),
        onSome: (block) =>
          Effect.succeed({
            dataDir: join(root, ".cairn-dev", "hosted"),
            ports: {
              web: FIRST_PORT + BLOCK_SIZE * block,
              worker: FIRST_PORT + BLOCK_SIZE * block + 1,
            },
          }),
      }),
    ),
  );
};
