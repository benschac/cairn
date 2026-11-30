import assert from "node:assert/strict";
import { test } from "node:test";

import { Array, Effect, HashSet, Option, Ref, Result, Schema } from "effect";

import { BLOCK_SIZE, BLOCKS, localPlanOf, NoFreePorts } from "./plan.ts";

/** Many roots, a few of them under one another, spread over the whole range by their hashes. */
const ROOTS = Array.makeBy(1500, (i) => `/Users/dev/work/tree-${i}/repo`);

// The range the spec names, written out rather than derived from the planner's constants.
const LOWEST = 4400;
const LAST_PORT = 8399;

// The Fetch standard's bad ports between 4400 and 8399, written out.
const refused = HashSet.make(5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697);
const blockOf = (web: number) => Array.makeBy(BLOCK_SIZE, (offset) => web + offset);
const isRefused = (web: number) => Array.some(blockOf(web), (port) => HashSet.has(refused, port));
/** The block after `web`'s, wrapping, past any block holding a refused port. */
const blockAfter = (web: number): number => {
  const next = web + BLOCK_SIZE > LAST_PORT ? LOWEST : web + BLOCK_SIZE;
  return isRefused(next) ? blockAfter(next) : next;
};

const planOf = (root: string, taken: Iterable<number> = []) => {
  const takenPorts = HashSet.fromIterable(taken);
  return Effect.runSync(
    localPlanOf(root, (port) => Effect.succeed(!HashSet.has(takenPorts, port))),
  );
};

const portsOf = (plan: ReturnType<typeof planOf>) => [plan.ports.web, plan.ports.worker];

await test("the data directory is always inside the root", () => {
  Array.forEach(ROOTS, (root) => {
    assert.equal(planOf(root).dataDir, `${root}/.cairn-dev/hosted`);
  });
});

await test("two different roots never share a data directory", () => {
  const dirs = Array.map(ROOTS, (root) => planOf(root).dataDir);
  assert.equal(Array.length(Array.dedupe(dirs)), Array.length(ROOTS));
});

await test("a known root gets the block its hash names", () => {
  // SHA-256("/Users/dev/work/tree-0/repo") starts with a two-byte value whose remainder mod 400 is 114.
  assert.deepEqual(planOf("/Users/dev/work/tree-0/repo").ports, { web: 5540, worker: 5541 });
});

await test("every port lies in 4400 to 8399, and web and worker differ", () => {
  Array.forEach(ROOTS, (root) => {
    const { web, worker } = planOf(root).ports;
    assert.ok(web >= LOWEST && web <= LAST_PORT && worker >= LOWEST && worker <= LAST_PORT);
    assert.notEqual(web, worker);
    assert.equal(web % BLOCK_SIZE, 0);
    assert.equal(worker, web + 1);
  });
});

await test("the roots spread over many blocks, so the hash decides the first block", () => {
  const webs = Array.map(ROOTS, (root) => planOf(root).ports.web);
  assert.ok(Array.length(Array.dedupe(webs)) > BLOCKS / 2);
});

await test("a plan made while another plan's ports are taken shares no port with it", () => {
  Array.forEach(Array.zip(ROOTS, Array.drop(ROOTS, 1)), ([a, b]) => {
    const first = planOf(a);
    const second = planOf(b, portsOf(first));
    assert.deepEqual(Array.intersection(portsOf(first), portsOf(second)), []);
  });
});

await test("a root whose first block is taken gets the next block, and wraps at the end", () => {
  Array.forEach(ROOTS, (root) => {
    const first = planOf(root).ports.web;
    // One port of the block is enough to take it, not only web and worker.
    const next = planOf(root, [first + BLOCK_SIZE - 1]).ports.web;
    assert.equal(next, blockAfter(first));
  });
  const edge = Array.findFirst(
    ROOTS,
    (root) => planOf(root).ports.web === LAST_PORT - BLOCK_SIZE + 1,
  );
  assert.ok(Option.isSome(edge), "some root starts in the last block");
  assert.equal(planOf(edge.value, [LAST_PORT - BLOCK_SIZE + 1]).ports.web, LOWEST);
});

await test("the same root and the same free ports give the same plan", () => {
  Array.forEach(ROOTS, (root, i) => {
    const taken = Array.makeBy(i % 7, (k) => LOWEST + BLOCK_SIZE * k * 13);
    assert.deepEqual(planOf(root, taken), planOf(root, taken));
  });
});

await test("no plan's block holds a port that browsers refuse", () => {
  Array.forEach(ROOTS, (root) => {
    const web = planOf(root).ports.web;
    assert.ok(!isRefused(web), `${root}: ${web}`);
  });
  // SHA-256("/Users/dev/work/tree-129/repo") names block 160, which starts at 6000, computed apart.
  assert.equal(planOf("/Users/dev/work/tree-129/repo").ports.web, 6010);
});

await test("with no free block the plan fails and says so", () => {
  const { outcome, probed } = Effect.runSync(
    Effect.gen(function* () {
      const seen = yield* Ref.make(HashSet.empty<number>());
      const planned = yield* Effect.result(
        localPlanOf("/work/full", (port) =>
          Ref.update(seen, HashSet.add(port)).pipe(Effect.as(false)),
        ),
      );
      return { outcome: planned, probed: yield* Ref.get(seen) };
    }),
  );
  assert.ok(Result.isFailure(outcome));
  assert.ok(Schema.is(NoFreePorts)(outcome.failure));
  assert.equal(outcome.failure.tried, BLOCKS);
  assert.match(outcome.failure.message, /no free block/);
  // Every block was tried: each one's first port was probed, and no block's later ports were.
  assert.equal(HashSet.size(probed), BLOCKS);
  assert.ok(HashSet.has(probed, LOWEST) && HashSet.has(probed, LAST_PORT - BLOCK_SIZE + 1));
});
