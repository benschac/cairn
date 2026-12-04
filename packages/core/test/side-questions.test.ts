import { Slug } from "@prddd/contract";
import { expect, it } from "@effect/vitest";
import { Array, Predicate, Record, Result, Schema, String, Struct } from "effect";

import { sectionQuestions, sideDecisionsOf, withSideQuestions } from "../src/judging/questions.ts";
import {
  MAX_SIDE_QUESTIONS,
  SIDE_QUESTIONS,
  SideQuestion,
  sideQuestionsFrom,
} from "../src/judging/side-questions.ts";

/** Wordings for from one entry up to the most one question holds. */
const Allowed = Schema.Array(SideQuestion.fields.wording).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_SIDE_QUESTIONS),
);
/** Wordings for more entries than one question may hold. */
const TooMany = Schema.Array(SideQuestion.fields.wording).check(
  Schema.isMinLength(MAX_SIDE_QUESTIONS + 1),
  Schema.isMaxLength(MAX_SIDE_QUESTIONS + 3),
);

/** A list of side questions with the given wordings and distinct IDs. */
const listOf = (wordings: ReadonlyArray<string>) =>
  Array.map(wordings, (wording, index) => ({ id: Slug.make(`q${index}`), wording }));

it("the shipped list decodes, with the first questions written for faithful and inScope", () => {
  expect(Result.isSuccess(sideQuestionsFrom(SIDE_QUESTIONS))).toBe(true);
  expect(Array.map(SIDE_QUESTIONS.faithful, Struct.get("id"))).toEqual([
    "named",
    "statements",
    "edges",
  ]);
  expect(Array.map(SIDE_QUESTIONS.inScope, Struct.get("id"))).toEqual([
    "no-extra-command",
    "no-extra-store",
  ]);
});

it.prop(
  "a list of up to five entries for each question decodes",
  [Allowed, Allowed],
  ([faithful, inScope]) => {
    expect(
      Result.isSuccess(sideQuestionsFrom({ faithful: listOf(faithful), inScope: listOf(inScope) })),
    ).toBe(true);
  },
);

it.prop("a sixth entry for faithful is refused", [TooMany, Allowed], ([faithful, inScope]) => {
  expect(
    Result.isFailure(sideQuestionsFrom({ faithful: listOf(faithful), inScope: listOf(inScope) })),
  ).toBe(true);
});

it.prop("a sixth entry for inScope is refused", [Allowed, TooMany], ([faithful, inScope]) => {
  expect(
    Result.isFailure(sideQuestionsFrom({ faithful: listOf(faithful), inScope: listOf(inScope) })),
  ).toBe(true);
});

it.prop(
  "two entries with one ID in a list are refused",
  [Schema.String, Schema.String],
  ([a, b]) => {
    const twice = [
      { id: "same", wording: a },
      { id: "same", wording: b },
    ];
    expect(Result.isFailure(sideQuestionsFrom({ faithful: twice, inScope: [] }))).toBe(true);
    expect(Result.isFailure(sideQuestionsFrom({ faithful: [], inScope: twice }))).toBe(true);
  },
);

it("a key other than faithful or inScope is refused", () => {
  expect(Result.isFailure(sideQuestionsFrom({ ...SIDE_QUESTIONS, buildable: [] }))).toBe(true);
  expect(Result.isFailure(sideQuestionsFrom({ faithful: [] }))).toBe(true);
});

it("an entry with an ID that is not a slug is refused", () => {
  expect(
    Result.isFailure(
      sideQuestionsFrom({ faithful: [{ id: "Not A Slug", wording: "Is it?" }], inScope: [] }),
    ),
  ).toBe(true);
});

it.prop(
  "withSideQuestions adds one probability decision per side question and keeps the rest",
  [Allowed, Allowed],
  ([faithful, inScope]) => {
    const sides = { faithful: listOf(faithful), inScope: listOf(inScope) };
    const extended = withSideQuestions(sectionQuestions, sides);
    const added = Array.map(sideDecisionsOf(sides), Struct.get("key"));

    expect(extended.input).toBe(sectionQuestions.input);
    expect(Record.keys(extended.decisions)).toEqual(
      expect.arrayContaining(Array.appendAll(Record.keys(sectionQuestions.decisions), added)),
    );
    expect(Record.size(extended.decisions)).toBe(
      Record.size(sectionQuestions.decisions) + Array.dedupe(added).length,
    );
    expect(
      Array.every(added, (key) => Predicate.isTagged(extended.decisions[key], "Probability")),
    ).toBe(true);
    expect(
      Array.every(
        added,
        (key) =>
          String.startsWith("side.faithful.")(key) || String.startsWith("side.inScope.")(key),
      ),
    ).toBe(true);
  },
);

it("each side decision is named side.<question>.<id> and asked as its wording is written", () => {
  const extended = withSideQuestions(sectionQuestions, SIDE_QUESTIONS);
  expect(Record.keys(extended.decisions)).toEqual(
    expect.arrayContaining([
      "side.faithful.named",
      "side.faithful.statements",
      "side.faithful.edges",
      "side.inScope.no-extra-command",
      "side.inScope.no-extra-store",
    ]),
  );
  const named = extended.decisions["side.faithful.named"];
  expect(Predicate.isTagged(named, "Probability") ? named.instructions : undefined).toBe(
    SIDE_QUESTIONS.faithful[0]?.wording,
  );
});
