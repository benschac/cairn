import { expect, it } from "@effect/vitest";
import { Array, Predicate, Result, Schema, String, Struct } from "effect";

import {
  PrdSectionId,
  SectionId,
  SessionId,
  SpecSectionId,
  Trailers,
  formatTrailers,
  parseTrailers,
} from "../src/index.ts";

const failure = (message: string) =>
  Result.match(parseTrailers(message), {
    onFailure: (error) => error.reason,
    onSuccess: () => "parsed",
  });

it.prop("formatting trailers then parsing them round-trips", [Trailers], ([trailers]) => {
  const message = `Add a thing\n\nBody text.\n\n${formatTrailers(trailers)}\n`;
  expect(parseTrailers(message)).toEqual(Result.succeed(trailers));
});

it.prop("a second Cairn-Task is refused", [Trailers], ([trailers]) => {
  expect(failure(`${formatTrailers(trailers)}\nCairn-Task: t99`)).toBe("duplicate-task");
});

it.prop("a second Cairn-Session is refused", [Trailers], ([trailers]) => {
  const withSession = formatTrailers(
    Struct.assign(trailers, { sessionId: Schema.decodeSync(SessionId)("s_abcdef") }),
  );
  expect(failure(`${withSession}\nCairn-Session: s_abcdef`)).toBe("duplicate-session");
});

it.prop("a message missing the task or sections is refused", [Trailers], ([t]) => {
  const lines = String.split(formatTrailers(t), "\n");
  const without = (key: string) =>
    Array.join(Array.filter(lines, Predicate.not(String.startsWith(key))), "\n");
  expect(failure(without("Cairn-Task"))).toBe("missing-task");
  expect(failure(without("Cairn-Section"))).toBe("missing-section");
});

it.prop("a message without a Cairn-Session parses with no session", [Trailers], ([t]) => {
  const message = formatTrailers(Struct.omit(t, ["sessionId"]));
  expect(String.includes("Cairn-Session")(message)).toBe(false);
  expect(parseTrailers(message)).toEqual(Result.succeed(Struct.omit(t, ["sessionId"])));
});

// The spec of a session id, written out so that loosening SessionId fails this property. A newline
// ends the line and surrounding spaces or tabs are not part of the value; any other character is.
const mayPass = (id: string) =>
  /^s_[a-z0-9]{6,}$/u.test(id) || String.includes("\n")(id) || /^[ \t]|[ \t]$/u.test(id);

it.prop("a session id that does not match is refused", [Schema.String], ([text]) => {
  Array.forEach(Array.filter([text, `s_${text}`], Predicate.not(mayPass)), (bad) => {
    expect(failure(`Cairn-Task: t1\nCairn-Section: spec.a\nCairn-Session: ${bad}`)).not.toBe(
      "parsed",
    );
    expect(Schema.is(SessionId)(bad)).toBe(false);
  });
});

const withSession = (value: string) =>
  `Cairn-Task: t1\nCairn-Section: spec.a\nCairn-Session: ${value}`;

it("a trailer value with a stray carriage return or line separator is refused, not dropped", () => {
  expect(failure(withSession("s_abcdef\rx"))).toBe("invalid");
  expect(failure(withSession("s_abc\u{2028}def"))).toBe("invalid");
  expect(failure(withSession("s_abcdef\u{2029}"))).toBe("invalid");
  expect(failure("Cairn-Task: t1\rx\nCairn-Section: spec.a")).toBe("invalid");
  expect(failure("Cairn-Task: t1\nCairn-Section: spec.a\u{2028}")).toBe("invalid");
  expect(failure(withSession("s_abcdef"))).toBe("parsed");
});

it("a session id is s_ then six or more lowercase letters or digits", () => {
  expect(Schema.is(SessionId)("s_abcdef")).toBe(true);
  expect(Schema.is(SessionId)("s_abcde")).toBe(false);
  expect(Schema.is(SessionId)("s_ABCDEF")).toBe(false);
});

it("a message with no trailers is refused", () => {
  expect(failure("Just a subject")).toBe("missing-task");
});

it("a section that is neither a PRD nor a spec section is refused in the trailers", () => {
  expect(failure("Cairn-Task: t1\nCairn-Section: docs.viewer\nCairn-Session: s_abcdef")).toBe(
    "invalid",
  );
});

it.prop("PrdSectionId accepts prd.* and refuses spec.*", [SpecSectionId], ([spec]) => {
  const prd = `prd.${String.slice("spec.".length)(spec)}`;
  expect(Schema.is(PrdSectionId)(prd)).toBe(true);
  expect(Schema.is(SpecSectionId)(prd)).toBe(false);
  expect(Schema.is(SpecSectionId)(spec)).toBe(true);
  expect(Schema.is(PrdSectionId)(spec)).toBe(false);
  expect(Schema.is(SectionId)(prd)).toBe(true);
  expect(Schema.is(SectionId)(spec)).toBe(true);
});

it.prop("generated session ids are valid", [SessionId], ([id]) => {
  expect(Schema.is(SessionId)(id)).toBe(true);
});
