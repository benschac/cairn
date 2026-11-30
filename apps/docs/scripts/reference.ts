import { Array, Effect, Option, Predicate, Record, Ref, Schema, String } from "effect";
import { CliOutput, Command, type HelpDoc } from "effect/cli";
import { defaultConfig } from "../../../packages/contract/src/config.ts";
import { schemaDocuments } from "../../../packages/contract/scripts/generate-schema.ts";
import { prd } from "../../../packages/cli/src/commands/index.ts";
import { MainCheckout } from "../../../packages/cli/src/main-checkout.ts";

export interface ReferencePage {
  readonly slug: string;
  readonly title: string;
  readonly markdown: string;
}

const flagRows = (entries: ReadonlyArray<HelpDoc.FlagDoc>) =>
  Array.map(
    entries,
    (flag) =>
      `| \`--${flag.name}\` ${Array.join(flag.aliases, ", ")} | ${cell(flag.type)} | ${flag.required ? "yes" : "no"} | ${cell(Option.getOrElse(flag.description, () => "—"))} |`,
  );
const section = (heading: string, lines: ReadonlyArray<string>) =>
  Array.isReadonlyArrayEmpty(lines) ? [] : Array.appendAll(["", "## " + heading, ""], lines);
const flagTable = (entries: ReadonlyArray<HelpDoc.FlagDoc>) =>
  Array.isReadonlyArrayEmpty(entries)
    ? []
    : Array.appendAll(
        ["| Flag | Type | Required | Description |", "| --- | --- | --- | --- |"],
        flagRows(entries),
      );
const helpMarkdown = (help: HelpDoc.HelpDoc): string => {
  const flags = Array.appendAll(
    help.flags,
    Option.getOrElse(Option.fromUndefinedOr(help.inheritedFlags), () => []),
  );
  const args = Array.map(
    Option.getOrElse(Option.fromUndefinedOr(help.args), () => []),
    (arg) =>
      `- \`${arg.name}\` (${arg.type}, ${arg.required ? "required" : "optional"}${arg.variadic ? ", repeatable" : ""}). ${Option.getOrElse(arg.description, () => "")}`,
  );
  const children = Array.flatMap(
    Option.getOrElse(Option.fromUndefinedOr(help.subcommands), () => []),
    (g) => Array.map(g.commands, (c) => `- \`${c.name}\` ${c.description ?? ""}`),
  );
  return Array.join(
    Array.flatten([
      [help.description, "", "## Usage", "", "```sh", help.usage, "```"],
      section("Arguments", args),
      section("Flags", flagTable(flags)),
      section("Subcommands", children),
      section(
        "Global flags",
        flagTable(Option.getOrElse(Option.fromUndefinedOr(help.globalFlags), () => [])),
      ),
    ]),
    "\n",
  );
};
const pathsOf = (
  command: Command.Command.Any,
  parent: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<string>> => {
  const path = Array.append(parent, command.name);
  return Array.prepend(
    Array.flatMap(command.subcommands, (group) =>
      Array.flatMap(group.commands, (child) => pathsOf(child, path)),
    ),
    path,
  );
};

/** Ask the real CLI for its structured help. The help flag exits before a handler can run. */
export const commandPages = <Name extends string, Input, E, R, ContextInput>(
  root: Command.Command<Name, Input, ContextInput, E, R>,
) =>
  Effect.forEach(Array.drop(pathsOf(root, []), 1), (path) =>
    Effect.gen(function* () {
      const result = yield* Ref.make("");
      yield* Command.runWith(root, { version: "docs" })(
        Array.append(Array.drop(path, 1), "--help"),
      ).pipe(
        Effect.provide(
          CliOutput.layerPresenter({
            present: (event) =>
              Predicate.isTagged(event, "Help")
                ? Ref.set(result, helpMarkdown(event.helpDoc))
                : Effect.void,
          }),
        ),
      );
      const help = yield* Ref.get(result);
      const title = Array.join(path, " ");
      return {
        slug: "reference/cli/" + Array.join(Array.drop(path, 1), "/"),
        title,
        markdown: `# ${title}\n\n${help}\n`,
      };
    }),
  );

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const record = (value: unknown): Readonly<Record<string, unknown>> =>
  isRecord(value) ? value : {};
const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const cell = (value: string) => String.replaceAll("|", "\\|")(String.replaceAll("\n", " ")(value));

type Fields = Readonly<Record<string, unknown>>;
const alternatives = (node: Fields): ReadonlyArray<unknown> =>
  Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : [];
const typeOf = (node: Fields): string => {
  if (Array.isArray(node.enum))
    return Array.join(
      Array.map(node.enum, (value) => json(value)),
      " or ",
    );
  if (Predicate.isString(node.$ref)) return String.replace("#/$defs/", "")(node.$ref);
  if (node.type === "array") return `array of ${typeOf(record(node.items))}`;
  if (Predicate.isString(node.type)) return node.type;
  const choices = Array.dedupe(Array.map(alternatives(node), (child) => typeOf(record(child))));
  return Array.isArrayNonEmpty(choices) ? Array.join(choices, " or ") : "any";
};

export const filePage = (slug: string, filename: string, schema: Fields, defaults?: unknown) => {
  const warnings: Array<string> = [];
  const rows: Array<string> = [];
  const visit = (node: Fields, path: string, current: unknown, refs: ReadonlyArray<string>) => {
    if (
      Predicate.isString(node.$ref) &&
      String.startsWith("#/")(node.$ref) &&
      !Array.contains(refs, node.$ref)
    ) {
      const target = Array.reduce(
        Array.drop(String.split("/")(node.$ref), 1),
        schema,
        (parent, key) =>
          record(parent[String.replaceAll("~0", "~")(String.replaceAll("~1", "/")(key))]),
      );
      visit(target, path, current, Array.append(refs, node.$ref));
    }
    Array.forEach(alternatives(node), (variant, index) =>
      visit(record(variant), `${path} (variant ${index + 1})`, current, refs),
    );
    if (Predicate.isNotUndefined(node.items))
      visit(record(node.items), path + "[]", undefined, refs);
    Array.forEach(Record.toEntries(record(node.properties)), ([name, raw]) => {
      const field = record(raw);
      const key = path === "" ? name : `${path}.${name}`;
      const description = Predicate.isString(field.description) ? field.description : "—";
      if (description === "—") warnings.push(`${filename}: ${key} has no description`);
      const configured = record(current);
      const value = Record.has(configured, name) ? configured[name] : field.default;
      const required =
        Array.isArray(node.required) && Array.contains(node.required, name) ? "yes" : "no";
      const shown = value === undefined ? "—" : cell(json(value));
      rows.push(
        `| \`${key}\` | ${cell(typeOf(field))} | ${required} | ${shown} | ${cell(description)} |`,
      );
      visit(field, key, value, refs);
    });
  };
  visit(schema, "", defaults, []);
  const title = `.cairn/${filename}`;
  const page: ReferencePage = {
    slug: `reference/files/${slug}`,
    title,
    markdown: Array.join(
      Array.appendAll(
        [
          `# ${title}`,
          "",
          "| Field | Type | Required | Default | Description |",
          "| --- | --- | --- | --- | --- |",
        ],
        rows,
      ),
      "\n",
    ),
  };
  return { page, warnings };
};

const files = [
  ["manifest", "manifest.json", "manifest.schema.json"],
  ["config", "config.json", "config.schema.json"],
  ["events", "events.jsonl", "event.schema.json"],
  ["judgments", "judgments.json", "judgments.schema.json"],
  ["spec-index", "spec.json", "spec-index.schema.json"],
  ["trace", "trace.json", "trace.schema.json"],
] as const;

export const referencePages = () =>
  Effect.gen(function* () {
    const cli = yield* commandPages(prd).pipe(Effect.provide(MainCheckout.fixed(".")));
    const pages = yield* Effect.forEach(files, ([slug, filename, source]) =>
      Effect.gen(function* () {
        const { page, warnings } = filePage(
          slug,
          filename,
          schemaDocuments[source],
          slug === "config" ? defaultConfig : undefined,
        );
        if (Array.isArrayNonEmpty(warnings)) yield* Effect.logWarning(Array.join(warnings, "\n"));
        return page;
      }),
    );
    return Array.appendAll(cli, pages);
  });
