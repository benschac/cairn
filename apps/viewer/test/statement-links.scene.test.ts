import { UiStruct } from "@effect/ui";
import {
  decodeLink,
  PrdSectionId,
  SectionId,
  StatementId,
  Step,
  TaskId,
  type Link,
} from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, HashSet, Option, Record, Result, Schema, Struct } from "effect";

import { demoTrace } from "../src/demo.ts";
import { linkOf } from "../src/links.ts";
import { ScrollTarget, prdReferencesOf } from "../src/reader.ts";
import { Message } from "../src/message.ts";
import { Screen, TraceData } from "../src/model.ts";
import { CopyLink, ScrollPrdSection, openLink, update } from "../src/update.ts";
import { PressDivider } from "../src/view/dividerView.ts";
import {
  both,
  containing,
  data,
  inside,
  loaded,
  notContaining,
  readerMounted,
  resolved,
  unfolded,
  viewerScene,
  type ViewerSteps,
} from "./fixtures.ts";

const STATEMENT = "prd.launch.workspaces#v3";
const OWNER = "prd.launch.workspaces";
/** A task that carries the statement in its done-when list. */
const CARRIER = "t193";

const decodeStatementId = Schema.decodeSync(StatementId);
const decodePrdSectionId = Schema.decodeSync(PrdSectionId);
const decodeTaskId = Schema.decodeSync(TaskId);
const decodeScroll = Schema.decodeUnknownSync(
  Schema.Struct({ targets: Schema.Array(ScrollTarget) }),
);

const linkToStatement: Link = Result.getOrThrow(
  decodeLink("/statement/prd.launch.workspaces%23v3"),
);

const reading = unfolded(UiStruct.evolve(loaded, { screen: () => Screen.Reader() }));

const prdPane = data("prd-pane");
const statementIn = (id: string) => inside(prdPane, data("statement", id));
const markedStatements = inside(prdPane, both(data("statement"), data("marked")));
const reference = (id: string) => data("prd-reference", id);

interface Returned {
  readonly commands?: ReadonlyArray<{ readonly args?: unknown; readonly name: string }>;
}

const commandsOf = (result: Returned) =>
  Array.map(
    Option.getOrElse(Option.fromNullishOr(result.commands), () => []),
    (command) => [command.name, command.args],
  );

// OPENING A STATEMENT LINK

it("the link to a statement pins its owner, marks the statement and scrolls the PRD pane to it", () => {
  const opened = openLink(reading, linkToStatement);
  assert(opened.model.maybeLinkNotice).toEqual(Option.none());
  assert(opened.model.reader.maybePinned).toEqual(Option.some(decodePrdSectionId(OWNER)));
  assert(opened.model.reader.maybeLinkedStatement).toEqual(
    Option.some(decodeStatementId(STATEMENT)),
  );
  assert(linkOf(opened.model)).toEqual(linkToStatement);
  const scrolls = Array.filter(commandsOf(opened), ([name]) => name === "ScrollLinkTargets");
  assert(scrolls).toHaveLength(1);
  const [, args] = Option.getOrThrow(Array.head(scrolls));
  const { targets } = decodeScroll(args);
  assert(Array.flatMap(targets, (target) => target.selectors)).toContain(
    `[data-prd-pane] [data-statement="${STATEMENT}"]`,
  );
});

it("choosing an outline section releases the linked statement and its pin", () => {
  const inLedger = UiStruct.evolve(reading, { layout: () => "ledger" });
  const opened = openLink(inLedger, linkToStatement).model;
  assert(opened.layout).toBe("reader");
  assert(opened.reader.maybeLinkedStatement).toEqual(Option.some(decodeStatementId(STATEMENT)));
  const chosen = update(
    opened,
    Message.ClickedOutlineSection({ id: decodePrdSectionId("prd.goal") }),
  ).model;
  assert(chosen.reader.maybeLinkedStatement).toEqual(Option.none());
  assert(chosen.reader.maybePinned).toEqual(Option.none());
});

it("a statement that follows a passage of its own section replaces it in the link", () => {
  const quote = "After signing up, a person sees their personal workspace";
  const link: Link = Array.prepend(
    linkToStatement,
    Schema.decodeUnknownSync(Step)({ kind: "passage", quote, section: OWNER }),
  );
  const opened = openLink(reading, link).model;
  assert(opened.reader.maybePassage).toEqual(Option.none());
  assert(linkOf(opened)).toEqual(linkToStatement);
});

it("a link to a statement the trace no longer holds opens nothing and says why", () => {
  const removed = UiStruct.evolve(reading, {
    trace: () =>
      TraceData.Success({
        data: Struct.evolve(demoTrace, {
          prd: (prd) =>
            Struct.evolve(prd, {
              statements: Array.filter((statement) => statement.id !== STATEMENT),
            }),
        }),
      }),
  });
  const opened = openLink(removed, linkToStatement).model;
  assert(opened.reader.maybeLinkedStatement).toEqual(Option.none());
  assert(opened.maybeLinkNotice).toEqual(
    Option.some(
      "Nothing in this link opened. No done-when statement has this ID, so it was deleted or renumbered.",
    ),
  );
});

it("pinning another section, or unpinning, leaves the statement behind", () => {
  const opened = openLink(reading, linkToStatement).model;
  Array.forEach(
    [
      Message.ClickedStatusLine({ id: decodePrdSectionId(OWNER) }),
      Message.ClickedStatusLine({ id: decodePrdSectionId("prd.goal") }),
      Message.PressedEscape(),
    ],
    (message) =>
      assert(update(opened, message).model.reader.maybeLinkedStatement).toEqual(Option.none()),
  );
});

it.effect(
  "the statement reads without its ID, is marked, and its section shows open in a condensed PRD",
  () =>
    Effect.gen(function* () {
      const condensed = update(
        openLink(reading, linkToStatement).model,
        Message.ClickedCondensePrd(),
      );
      const s = yield* viewerScene(condensed.model);
      s.pipe(readerMounted)
        .expect(markedStatements)
        .toHaveCount(1)
        .expect(statementIn(STATEMENT))
        .toHaveAttribute("data-marked", "")
        .expect(statementIn(STATEMENT))
        .toHaveAttribute("data-wire", `statement:${STATEMENT}`)
        .expect(statementIn(STATEMENT))
        .toHaveText(containing("Draft: When two people edit the same PRD"))
        .expect(statementIn(STATEMENT))
        .toHaveText(notContaining("{#"))
        // Its siblings are shown, though neither marked nor linked.
        .expect(statementIn("prd.launch.workspaces#v2"))
        .toHaveAttribute("data-marked", false);
    }),
);

it.effect(
  "a statement that is not linked has no mark, and its ID button copies the statement's link",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted)
        .expect(markedStatements)
        .toHaveCount(0)
        .expect(inside(statementIn(STATEMENT), data("statement-id", STATEMENT)))
        .toHaveText(STATEMENT)
        .click(inside(statementIn(STATEMENT), data("statement-id", STATEMENT)))
        .pipe(
          resolved(
            CopyLink,
            Message.CompletedCopyLink({
              isCopied: true,
              path: "/statement/prd.launch.workspaces%23v3",
              request: 1,
            }),
          ),
        )
        .expect(inside(statementIn(STATEMENT), data("statement-id", STATEMENT)))
        .toHaveText("copied");
    }),
);

it("the statement's ID button sends the link of the statement alone", () => {
  const { commands: issued } = update(
    reading,
    Message.ClickedCopyLink({ path: "/statement/prd.launch.workspaces%23v3" }),
  );
  assert(
    Array.map(
      Option.getOrElse(Option.fromNullishOr(issued), () => []),
      (c) => c.name,
    ),
  ).toEqual(["CopyLink"]);
});

// CLICKING AN ID ANYWHERE

/** The reader with the task's detail panel open. */
const withTask = (id: string) =>
  UiStruct.evolve(reading, {
    detail: () => [{ id: decodeTaskId(id), kind: "task" as const }],
  });

const scrolledTop = (s: ViewerSteps) =>
  s.pipe(readerMounted).expectMount(PressDivider({ pane: "detail" }));

it.effect(
  "an ID in a task's done-when list scrolls the PRD to the statement and marks it, leaving the panel",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(withTask(CARRIER));
      s.pipe(scrolledTop)
        .expect(markedStatements)
        .toHaveCount(0)
        .click(inside(data("detail-part", "done-when"), reference(STATEMENT)))
        .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()))
        .expect(statementIn(STATEMENT))
        .toHaveAttribute("data-marked", "")
        .expect(markedStatements)
        .toHaveCount(1)
        .expect(inside(data("detail"), data("detail-part", "done-when")))
        .toExist();
    }),
);

it("the PRD ids a spec text may name are its sections, items and statements, not the document's title", () => {
  const references = prdReferencesOf(demoTrace);
  Array.forEach([OWNER, STATEMENT, "prd.cli", "prd.cli.lint"], (id) =>
    assert(HashSet.has(references, id)).toBe(true),
  );
  Array.forEach(["prd.cairn-mvp", "prd.cli.no-such-item", "prd.cli#v1"], (id) =>
    assert(HashSet.has(references, id)).toBe(false),
  );
});

it("closing the panel, or opening another node in it, ends a reference's mark", () => {
  const marked = update(
    withTask(CARRIER),
    Message.ClickedPrdReference({ id: decodeStatementId(STATEMENT) }),
  ).model;
  assert(update(marked, Message.ClickedCloseDetail()).model.reader.maybeMarked).toEqual(
    Option.none(),
  );
  assert(update(marked, Message.ClickedTrailStep({ index: 0 })).model.reader.maybeMarked).toEqual(
    Option.none(),
  );
});

it("folding the section a reference opened, or every section, ends the mark and folds it", () => {
  const condensed = update(reading, Message.ClickedCondensePrd()).model;
  const marked = update(
    condensed,
    Message.ClickedPrdReference({ id: decodeStatementId(STATEMENT) }),
  ).model;
  const folded = update(marked, Message.ClickedPrdHeading({ id: SectionId.make(OWNER) })).model;
  assert(folded.reader.maybeMarked).toEqual(Option.none());
  assert(Record.get(folded.reader.prdOpened, SectionId.make(OWNER))).toEqual(Option.some(false));
  assert(update(marked, Message.ClickedCondensePrd()).model.reader.maybeMarked).toEqual(
    Option.none(),
  );
});

it("a reference click scrolls to the statement and changes neither the pin nor the panel", () => {
  const before = withTask(CARRIER);
  const clicked = update(before, Message.ClickedPrdReference({ id: decodeStatementId(STATEMENT) }));
  assert(commandsOf(clicked)).toEqual([["ScrollPrdSection", { id: STATEMENT }]]);
  assert(clicked.model.reader.maybeMarked).toEqual(Option.some(decodeStatementId(STATEMENT)));
  assert(clicked.model.reader.maybePinned).toEqual(before.reader.maybePinned);
  assert(clicked.model.detail).toEqual(before.detail);
  // The next click elsewhere ends the mark.
  assert(
    update(clicked.model, Message.ClickedTask({ id: decodeTaskId("t1") })).model.reader.maybeMarked,
  ).toEqual(Option.none());
});

const inSpec = (id: string) => (model: typeof reading) =>
  UiStruct.evolve(model, {
    reader: (reader) =>
      UiStruct.evolve(reader, { opened: () => Record.singleton(SectionId.make(id), true) }),
  });

const STEP_SPEC = "spec.contract.links.statement-step";
const COVERAGE_SPEC = "spec.sections.item-coverage";
const PROOF_SPEC = "spec.viewer.deep-links.statement-links";

const pinned = (id: string) => (model: typeof reading) =>
  UiStruct.evolve(model, {
    reader: (reader) =>
      UiStruct.evolve(reader, { maybePinned: () => Option.some(decodePrdSectionId(id)) }),
  });

it.effect("a PRD ID in a spec section's keys in the detail panel is a button too", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(
      UiStruct.evolve(reading, {
        detail: () => [{ id: SectionId.make(STEP_SPEC), kind: "section" as const }],
      }),
    );
    s.pipe(scrolledTop)
      .click(
        inside(data("detail-key", "Implements"), reference("prd.deep-links.targets.statements")),
      )
      .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()))
      .expect(inside(prdPane, data("marked")))
      .toExist();
  }),
);

const fullSpec = (id: string) => inside(data("spec-pane"), data("full-spec", id));

it.effect("an ID in a spec card's full text scrolls the PRD to the statement and marks it", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(
      inSpec(STEP_SPEC)(pinned("prd.deep-links.targets.statements")(reading)),
    );
    s.pipe(readerMounted)
      .expect(markedStatements)
      .toHaveCount(0)
      .click(inside(fullSpec(STEP_SPEC), reference(STATEMENT)))
      .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()))
      .expect(statementIn(STATEMENT))
      .toHaveAttribute("data-marked", "")
      .expect(markedStatements)
      .toHaveCount(1);
  }),
);

it.effect(
  "a section ID and a list item ID in a spec section's text mark the heading and the item",
  () =>
    Effect.gen(function* () {
      const buttons = inside(fullSpec(COVERAGE_SPEC), reference("prd.cli"));
      const itemButtons = inside(fullSpec(COVERAGE_SPEC), reference("prd.cli.lint"));
      const s = yield* viewerScene(inSpec(COVERAGE_SPEC)(pinned("prd.section-ids.items")(reading)));
      s.pipe(readerMounted)
        .expect(buttons)
        .toExist()
        .expect(itemButtons)
        .toExist()
        .click(itemButtons)
        .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()))
        .expect(inside(prdPane, both(data("item", "prd.cli.lint"), data("marked"))))
        .toExist()
        .click(buttons)
        .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()))
        .expect(inside(prdPane, both(data("section", "prd.cli"), data("marked"))))
        .toExist()
        .expect(inside(prdPane, both(data("item", "prd.cli.lint"), data("marked"))))
        .toHaveCount(0);
    }),
);

it.effect("a statement ID in a spec section's plain text is a button too", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(
      inSpec(PROOF_SPEC)(pinned("prd.deep-links.targets.statements")(reading)),
    );
    s.pipe(readerMounted)
      .expect(inside(fullSpec(PROOF_SPEC), reference("prd.deep-links.targets.statements#v1")))
      .toExist();
  }),
);

const summaryOf = (id: string) => inside(data("spec-pane"), data("summary", id));

it.effect("a PRD ID in a closed spec card's summary is a button too, and an unknown one text", () =>
  Effect.gen(function* () {
    const withIds = UiStruct.evolve(pinned("prd.deep-links.targets.statements")(reading), {
      trace: () =>
        TraceData.Success({
          data: Struct.evolve(demoTrace, {
            spec: (spec) =>
              Struct.evolve(spec, {
                sections: Array.map((section) =>
                  section.id === STEP_SPEC
                    ? Struct.evolve(section, {
                        summary: () => `Opens \`prd.cli.lint\` and ${STATEMENT}, not \`prd.gone\`.`,
                      })
                    : section,
                ),
              }),
          }),
        }),
    });
    const s = yield* viewerScene(withIds);
    s.pipe(readerMounted)
      .expect(inside(summaryOf(STEP_SPEC), reference("prd.cli.lint")))
      .toExist()
      .expect(inside(summaryOf(STEP_SPEC), reference("prd.gone")))
      .toHaveCount(0)
      .expect(summaryOf(STEP_SPEC))
      .toHaveText(containing("prd.gone"))
      .click(inside(summaryOf(STEP_SPEC), reference(STATEMENT)))
      .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()))
      .expect(statementIn(STATEMENT))
      .toHaveAttribute("data-marked", "");
  }),
);

it.effect("an ID the trace does not hold stays text, not a dead button", () =>
  Effect.gen(function* () {
    const withoutIt = UiStruct.evolve(
      inSpec(STEP_SPEC)(pinned("prd.deep-links.targets.statements")(reading)),
      {
        trace: () =>
          TraceData.Success({
            data: Struct.evolve(demoTrace, {
              prd: (prd) =>
                Struct.evolve(prd, {
                  statements: Array.filter((statement) => statement.id !== STATEMENT),
                }),
            }),
          }),
      },
    );
    const s = yield* viewerScene(withoutIt);
    s.pipe(readerMounted)
      .expect(fullSpec(STEP_SPEC))
      .toHaveText(containing(STATEMENT))
      .expect(inside(fullSpec(STEP_SPEC), reference(STATEMENT)))
      .toHaveCount(0);
  }),
);

it.effect(
  "a statement's section shows open while a reference marks it, though the PRD is condensed",
  () =>
    Effect.gen(function* () {
      const folded = update(reading, Message.ClickedCondensePrd()).model;
      const marked = update(
        folded,
        Message.ClickedPrdReference({ id: decodeStatementId(STATEMENT) }),
      );
      const s = yield* viewerScene(marked.model);
      s.pipe(readerMounted)
        .expect(statementIn(STATEMENT))
        .toHaveAttribute("data-marked", "")
        // Another section's statements stay folded away.
        .expect(statementIn("prd.cli.init.agent-files#v1"))
        .toHaveCount(0);
    }),
);
