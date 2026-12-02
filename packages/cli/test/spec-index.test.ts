import {
  Manifest,
  PrdSectionId,
  SpecIndexJson,
  SpecSectionId,
  SpecTest,
  TaskId,
} from "@prddd/contract";
import type { IndexProse, SpecIndex } from "@prddd/contract";
import { bodyHashOf } from "@prddd/core/replan";
import { sectionsOf } from "@prddd/core/sections";
import { STACKS_CLOSE, STACKS_OPEN } from "@prddd/core/stack-diagram";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  Array,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Number,
  Option,
  Order,
  Ref,
  Result,
  Schema,
  String,
  Struct,
} from "effect";
import { TestClock, TestConsole } from "effect/testing";

import { Planner, PlannerError } from "../src/planner.ts";
import type { IndexTarget } from "../src/planner.ts";
import { editedOf, specIndexOf, specIndexText } from "../src/spec-index.ts";
import type { SpecIndexInput } from "../src/spec-index.ts";

const decodeId = Schema.decodeSync(SpecSectionId);
const decodeTask = Schema.decodeSync(TaskId);
const decodePrd = Schema.decodeSync(PrdSectionId);

const unused = () => Effect.die("unused");

/** The prose a stub planner returns for a section: its summary names the section and the round. */
const proseFor = (id: string, round: number): IndexProse => ({
  artifacts: [],
  decisions: [],
  requirements: [],
  summary: `round ${round}: ${id}`,
  tests: [],
});

/** A planner that records the sections it is asked to index. */
const stubPlanner = (calls: Ref.Ref<ReadonlyArray<string>>, round: number) =>
  Planner.of({
    index: (target: IndexTarget) =>
      Ref.update(calls, Array.append(target.id)).pipe(Effect.as(proseFor(target.id, round))),
    sections: unused,
    spec: unused,
    splitSection: unused,
    statements: unused,
    splitTask: unused,
    splitTrunk: unused(),
    tasks: unused,
  });

/** Indexes with a stub planner, and gives back the index and the sections it was asked about. */
const indexing = Effect.fn("indexing")(function* (input: SpecIndexInput, round = 1) {
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const index = yield* specIndexOf(input).pipe(
    Effect.provideService(Planner, stubPlanner(calls, round)),
  );
  return { calls: yield* Ref.get(calls), index };
});

const manifestOf = Effect.fn("manifestOf")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(
    new URL("../../../.cairn/manifest.json", import.meta.url).pathname,
  );
  return yield* Schema.decodeEffect(Schema.fromJsonString(Manifest))(text);
});

/** A spec of one heading per level, in order, with the IDs `spec.s0`, `spec.s1` and so on. */
const specOf = (levels: ReadonlyArray<number>) =>
  Array.join(
    Array.map(
      levels,
      (level, at) => `${String.repeat(level)("#")} Section ${at} {#spec.s${at}}\n\nText ${at}.\n`,
    ),
    "\n",
  );

const PRD = "# Product {#prd.product}\n\nWhat it is.\n";

const inputOf = (
  manifest: Manifest,
  spec: string,
  rest: Partial<SpecIndexInput> = {},
): SpecIndexInput => ({
  changed: [],
  manifest,
  previous: Option.none(),
  prd: PRD,
  spec,
  written: [],
  ...rest,
});

const Levels = Schema.Array(Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 1 }))).check(
  Schema.isMinLength(1),
);

/** The index of the nearest heading above `at` of a lower level, which is its parent. */
const parentAt = (levels: ReadonlyArray<number>, at: number): Option.Option<number> =>
  Array.findLastIndex(Array.take(levels, at), (above) => above < (levels[at] ?? 0));

it.effect.prop(
  "every section is indexed once, in document order, under the nearest heading above it",
  [Levels],
  ([levels]) =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const { calls, index } = yield* indexing(inputOf(manifest, specOf(levels)));
      expect(calls).toHaveLength(levels.length);
      expect(Array.map(index.sections, (section) => section.id)).toEqual(
        Array.map(levels, (_level, at) => `spec.s${at}`),
      );
      Array.forEach(index.sections, (section, at) => {
        expect(section.level).toBe(levels[at]);
        expect(section.parent).toBe(
          Option.getOrNull(Option.map(parentAt(levels, at), (above) => `spec.s${above}`)),
        );
        expect(section.children).toEqual(
          Array.filterMap(levels, (_level, other) =>
            Option.exists(parentAt(levels, other), (above) => above === at)
              ? Result.succeed(`spec.s${other}`)
              : Result.failVoid,
          ),
        );
        expect(section.summary).toBe(`round 1: spec.s${at}`);
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.prop(
  "a section with an entry keeps it, and only a section named as changed is indexed again",
  [Levels, Schema.Int.check(Schema.isBetween({ maximum: 99, minimum: 0 }))],
  ([levels, pick]) =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const spec = specOf(levels);
      const { index: first } = yield* indexing(inputOf(manifest, spec));
      const kept = yield* indexing(inputOf(manifest, spec, { previous: Option.some(first) }), 2);
      expect(kept.calls).toEqual([]);
      expect(kept.index).toEqual(first);
      const chosen = `spec.s${pick % levels.length}`;
      const again = yield* indexing(
        inputOf(manifest, spec, { changed: [decodeId(chosen)], previous: Option.some(first) }),
        2,
      );
      expect(again.calls).toEqual([chosen]);
      expect(Array.map(again.index.sections, (section) => section.summary)).toEqual(
        Array.map(levels, (_level, at) =>
          `spec.s${at}` === chosen ? `round 2: ${chosen}` : `round 1: spec.s${at}`,
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "a partial refresh reindexes a renamed heading, indexes a new section and drops removed ones",
  () =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const { index: first } = yield* indexing(inputOf(manifest, specOf([1, 2, 2])));
      const spec = "# Renamed {#spec.s0}\n\nText 0.\n\n## Three {#spec.s3}\n\nNew.\n";
      const { calls, index } = yield* indexing(
        inputOf(manifest, spec, { previous: Option.some(first) }),
        2,
      );
      expect(Array.sort(calls, Order.String)).toEqual(["spec.s0", "spec.s3"]);
      expect(index.sections[0]?.summary).toBe("round 2: spec.s0");
      expect(index.sections[0]?.indexedFrom).toBe(first.sections[0]?.indexedFrom);
      expect(Array.map(index.sections, (section) => section.id)).toEqual(["spec.s0", "spec.s3"]);
      expect(index.sections[0]?.children).toEqual(["spec.s3"]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "the derived fields come from the section's own keys, the manifest and the human marker",
  () =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const model = manifest.tasks[0];
      const [child, top] = [decodeId("spec.top.a"), decodeId("spec.top")];
      const tasked = {
        ...manifest,
        tasks: Array.make(
          { ...model, id: decodeTask("ta"), specSections: Array.make(child) },
          { ...model, id: decodeTask("tb"), specSections: Array.make(child, top) },
        ),
      };
      const spec = Array.join(
        [
          "# Top {#spec.top}",
          "",
          "- Implements: `prd.product`",
          "- Files: `packages/top.ts`",
          "",
          "## A {#spec.top.a}",
          "",
          "- Files: `packages/a.ts`",
          "- Depends on: `spec.top`",
          "- Defers: `prd.later`",
          "- Context: `prd.background`",
          "",
          "<!-- human -->",
          "",
        ],
        "\n",
      );
      const { index } = yield* indexing(inputOf(tasked, spec, { written: [top] }));
      const [topEntry, childEntry] = index.sections;
      expect(topEntry?.implements).toEqual(["prd.product"]);
      expect(topEntry?.files).toEqual(["packages/top.ts"]);
      expect(topEntry?.tasks).toEqual(["tb"]);
      expect(topEntry?.human).toBe(false);
      expect(topEntry?.writtenFrom.body).toBe(
        bodyHashOf("\n- Implements: `prd.product`\n- Files: `packages/top.ts`\n"),
      );
      expect(topEntry?.writtenFrom.prd).toEqual({ "prd.product": bodyHashOf("\nWhat it is.\n") });
      expect(childEntry?.implements).toEqual([]);
      expect(childEntry?.files).toEqual(["packages/a.ts"]);
      expect(childEntry?.dependsOn).toEqual(["spec.top"]);
      expect(childEntry?.defers).toEqual(["prd.later"]);
      expect(childEntry?.context).toEqual(["prd.background"]);
      expect(childEntry?.tasks).toEqual(["ta", "tb"]);
      expect(childEntry?.human).toBe(true);
      expect(childEntry?.writtenFrom.body).toBeNull();
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "writtenFrom is kept when a person edits the body, and replaced when prddd rewrites it",
  () =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const id = decodeId("spec.s0");
      const { index: first } = yield* indexing(
        inputOf(manifest, "# One {#spec.s0}\n\nOld.\n", { written: [id] }),
      );
      const { index: edited } = yield* indexing(
        inputOf(manifest, "# One {#spec.s0}\n\nEdited.\n", {
          changed: [id],
          previous: Option.some(first),
        }),
      );
      const rewritten = yield* indexing(
        inputOf(manifest, "# One {#spec.s0}\n\nRewritten.\n", {
          previous: Option.some(first),
          written: [id],
        }),
        2,
      );
      expect(first.sections[0]?.writtenFrom.body).toBe(bodyHashOf("\nOld.\n"));
      expect(edited.sections[0]?.writtenFrom).toEqual(first.sections[0]?.writtenFrom);
      expect(rewritten.calls).toEqual(["spec.s0"]);
      expect(rewritten.index.sections[0]?.writtenFrom.body).toBe(bodyHashOf("\nRewritten.\n"));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.prop(
  "an edited section is read once: after indexing what editedOf names, nothing is edited",
  [Levels, Schema.Array(Schema.Boolean).check(Schema.isMaxLength(8))],
  ([levels, edits]) =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const spec = specOf(levels);
      const ids = Array.map(levels, (_level, at) => decodeId(`spec.s${at}`));
      // prddd writes every section, then a person edits some of them.
      const first = yield* indexing(inputOf(manifest, spec, { written: ids }));
      const edited = Array.filter(ids, (_id, at) => edits[at] === true);
      const now = Array.reduce(Array.range(0, Array.length(levels) - 1), spec, (text, at) =>
        edits[at] === true ? String.replace(`Text ${at}.`, `Text ${at}, edited.`)(text) : text,
      );
      const changed = editedOf(now, first.index);
      const second = yield* indexing(
        inputOf(manifest, now, { changed, previous: Option.some(first.index) }),
        2,
      );
      // The next run finds nothing to read, though `writtenFrom` still says a person edited them.
      const third = yield* indexing(
        inputOf(manifest, now, {
          changed: editedOf(now, second.index),
          previous: Option.some(second.index),
        }),
        3,
      );
      expect(changed).toEqual(edited);
      expect(Array.sort(second.calls, Order.String)).toEqual(Array.sort(edited, Order.String));
      expect(third.calls).toEqual([]);
      expect(Array.map(third.index.sections, (section) => section.writtenFrom)).toEqual(
        Array.map(first.index.sections, (section) => section.writtenFrom),
      );
      expect(Array.map(third.index.sections, (section) => section.summary)).toEqual(
        Array.map(ids, (id) => `round ${Array.contains(edited, id) ? 2 : 1}: ${id}`),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.prop(
  "a section a person wrote is read again when its body is no longer the one it was indexed from",
  [Levels, Schema.Array(Schema.Boolean).check(Schema.isMaxLength(8))],
  ([levels, edits]) =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const spec = specOf(levels);
      const ids = Array.map(levels, (_level, at) => decodeId(`spec.s${at}`));
      // Nothing is in `written`, so a person wrote every section.
      const first = yield* indexing(inputOf(manifest, spec));
      const edited = Array.filter(ids, (_id, at) => edits[at] === true);
      const now = Array.reduce(Array.range(0, Array.length(levels) - 1), spec, (text, at) =>
        edits[at] === true ? String.replace(`Text ${at}.`, `Text ${at}, edited.`)(text) : text,
      );
      const changed = editedOf(now, first.index);
      const second = yield* indexing(
        inputOf(manifest, now, { changed, previous: Option.some(first.index) }),
        2,
      );
      expect(Array.map(first.index.sections, (section) => section.writtenFrom.body)).toEqual(
        Array.map(ids, () => null),
      );
      expect(Array.map(first.index.sections, (section) => section.indexedFrom)).toEqual(
        Array.map(sectionsOf(spec), (section) => bodyHashOf(section.body)),
      );
      expect(editedOf(spec, first.index)).toEqual([]);
      expect(changed).toEqual(edited);
      expect(Array.sort(second.calls, Order.String)).toEqual(Array.sort(edited, Order.String));
      expect(editedOf(now, second.index)).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.prop(
  "an entry for a section a person wrote that records no indexedFrom is read once, edited or not",
  [Levels],
  ([levels]) =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const spec = specOf(levels);
      const ids = Array.map(levels, (_level, at) => decodeId(`spec.s${at}`));
      const first = yield* indexing(inputOf(manifest, spec));
      // The index as it was before `indexedFrom` was recorded: nothing says what each entry was read from.
      const before: SpecIndex = Struct.evolve(first.index, {
        sections: (sections) =>
          Array.map(sections, (section) => Struct.omit(section, ["indexedFrom"])),
      });
      const changed = editedOf(spec, before);
      const second = yield* indexing(
        inputOf(manifest, spec, { changed, previous: Option.some(before) }),
        2,
      );
      expect(changed).toEqual(ids);
      expect(Array.sort(second.calls, Order.String)).toEqual(Array.sort(ids, Order.String));
      expect(editedOf(spec, second.index)).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

/** A spec of one section that holds `diagram` between the stack diagram's markers. */
const specWith = (diagram: string) =>
  `# One {#spec.s0}\n\nAbove.\n\n${STACKS_OPEN}\n${diagram}\n${STACKS_CLOSE}\n\nBelow.\n`;

it.effect(
  "the stack diagram is not read: the planner is not sent it, and drawing it again does not name its section",
  () =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const calls = yield* Ref.make<ReadonlyArray<string>>([]);
      const bodies = yield* Ref.make<ReadonlyArray<string>>([]);
      const index = yield* specIndexOf(inputOf(manifest, specWith("first"))).pipe(
        Effect.provideService(
          Planner,
          Planner.of({
            ...stubPlanner(calls, 1),
            index: (target: IndexTarget) =>
              Ref.update(bodies, Array.append(target.body)).pipe(Effect.as(proseFor(target.id, 1))),
          }),
        ),
      );
      const sent = yield* Ref.get(bodies);
      expect(sent).toEqual([`\nAbove.\n\n${STACKS_OPEN}\n${STACKS_CLOSE}\n\nBelow.\n`]);
      expect(editedOf(specWith("second, and longer"), index)).toEqual([]);
      expect(
        editedOf(String.replace("Above.", "Above, edited.")(specWith("first")), index),
      ).toEqual(["spec.s0"]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("eight sections are indexed at once, and no more", () =>
  Effect.gen(function* () {
    const manifest = yield* manifestOf();
    const flying = yield* Ref.make(0);
    const most = yield* Ref.make(0);
    // Each call takes a second, so the calls in flight at once are the ones started together.
    const slow = Planner.of({
      index: (target: IndexTarget) =>
        Ref.updateAndGet(flying, Number.increment).pipe(
          Effect.flatMap((now) => Ref.update(most, (seen) => Number.max(seen, now))),
          Effect.andThen(Effect.sleep(Duration.seconds(1))),
          Effect.andThen(Ref.update(flying, Number.decrement)),
          Effect.as(proseFor(target.id, 1)),
        ),
      sections: unused,
      spec: unused,
      splitSection: unused,
      statements: unused,
      splitTask: unused,
      splitTrunk: unused(),
      tasks: unused,
    });
    const spec = specOf(Array.makeBy(20, () => 1));
    const fiber = yield* Effect.forkChild(
      specIndexOf(inputOf(manifest, spec)).pipe(Effect.provideService(Planner, slow)),
    );
    yield* TestClock.adjust(Duration.seconds(20));
    const index = yield* Fiber.join(fiber);
    const peak = yield* Ref.get(most);
    expect([peak, Array.length(index.sections)]).toEqual([8, 20]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("a failed index call fails the whole index with its PlannerError", () =>
  Effect.gen(function* () {
    const manifest = yield* manifestOf();
    const broken = Planner.of({
      index: () => Effect.fail(new PlannerError({ call: "index", reason: "unreachable" })),
      sections: unused,
      spec: unused,
      splitSection: unused,
      statements: unused,
      splitTask: unused,
      splitTrunk: unused(),
      tasks: unused,
    });
    const failure = yield* Effect.flip(
      specIndexOf(inputOf(manifest, specOf([1]))).pipe(Effect.provideService(Planner, broken)),
    );
    expect(failure.call).toBe("index");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.prop(
  "the file text decodes back to the same index and ends in one newline",
  [Levels],
  ([levels]) =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const { index } = yield* indexing(inputOf(manifest, specOf(levels)));
      const text = yield* specIndexText(index);
      const decoded = yield* Schema.decodeEffect(SpecIndexJson)(text);
      expect(String.endsWith("}\n")(text)).toBe(true);
      expect(decoded).toEqual(index);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "a test proves only statements the PRD has, with a warning for the rest, and each task lists what it carries",
  () =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const model = manifest.tasks[0];
      const tasked = {
        ...manifest,
        tasks: Array.make(
          {
            ...model,
            id: decodeTask("ta"),
            prdSections: Array.make(decodePrd("prd.product")),
            specSections: Array.make(decodeId("spec.s0")),
          },
          {
            ...model,
            id: decodeTask("tb"),
            prdSections: Array.make(decodePrd("prd.other")),
            specSections: Array.make(decodeId("spec.s0")),
          },
        ),
      };
      const prd = Array.join(
        [
          "# Product {#prd.product}",
          "",
          "Done when:",
          "",
          "- Draft: It shows. {#prd.product#v1}",
          "- It saves. {#prd.product#v2}",
          "",
          "## Other {#prd.other}",
          "",
        ],
        "\n",
      );
      const proving = Planner.of({
        index: () =>
          Effect.succeed({
            ...proseFor("spec.s0", 1),
            tests: Schema.decodeUnknownSync(Schema.Array(SpecTest))([
              {
                id: "spec.s0#t1",
                kind: "example",
                proves: ["prd.product#v1", "prd.product#v9"],
                text: "Shows.",
              },
              { id: "spec.s0#t2", kind: "example", proves: ["prd.product#v2"], text: "Saves." },
            ]),
          }),
        sections: unused,
        spec: unused,
        splitSection: unused,
        splitTask: unused,
        splitTrunk: unused(),
        statements: unused,
        tasks: unused,
      });
      const index = yield* specIndexOf(
        inputOf(tasked, "# One {#spec.s0}\n\nText.\n", { prd }),
      ).pipe(Effect.provideService(Planner, proving));
      expect(Array.map(index.sections[0]?.tests ?? [], ({ proves }) => proves)).toEqual([
        ["prd.product#v1"],
        ["prd.product#v2"],
      ]);
      expect(index.tasks).toEqual([
        {
          id: "ta",
          statements: [
            { draft: true, id: "prd.product#v1", provedBy: ["spec.s0#t1"] },
            { draft: false, id: "prd.product#v2", provedBy: ["spec.s0#t2"] },
          ],
        },
        { id: "tb", statements: [] },
      ]);
      const logged = yield* TestConsole.logLines;
      expect(logged).toEqual([
        "Warning: left out prd.product#v9 from the tests of spec.s0, which the PRD has no statement for.",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "an index call says why it was read: new with no entry, written when prddd wrote it, edited when only the body changed",
  () =>
    Effect.gen(function* () {
      const manifest = yield* manifestOf();
      const reasons = yield* Ref.make<ReadonlyArray<readonly [string, string]>>([]);
      const seen = yield* Ref.make<ReadonlyArray<string>>([]);
      const planner = Planner.of({
        ...stubPlanner(seen, 1),
        index: (target: IndexTarget) =>
          Ref.update(reasons, Array.append([target.id, target.reason] as const)).pipe(
            Effect.as(proseFor(target.id, 1)),
          ),
      });
      const first = yield* specIndexOf(inputOf(manifest, specOf([1, 1, 1]))).pipe(
        Effect.provideService(Planner, planner),
      );
      const firstReasons = yield* Ref.getAndSet(reasons, []);
      const decode = Schema.decodeSync(SpecSectionId);
      yield* specIndexOf(
        inputOf(manifest, specOf([1, 1, 1, 1]), {
          changed: [decode("spec.s0"), decode("spec.s2")],
          previous: Option.some(first),
          written: [decode("spec.s1"), decode("spec.s2")],
        }),
      ).pipe(Effect.provideService(Planner, planner));
      const secondReasons = yield* Ref.get(reasons);
      expect(Array.map(firstReasons, ([, reason]) => reason)).toEqual(["new", "new", "new"]);
      expect(
        Array.sort(
          secondReasons,
          Order.mapInput(String.Order, ([id]: readonly [string, string]) => id),
        ),
      ).toEqual([
        ["spec.s0", "edited"],
        ["spec.s1", "written"],
        ["spec.s2", "written"],
        ["spec.s3", "new"],
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
);
