import { Array, Effect, Option, Predicate, Record, Match, Schema, String } from "effect";
import { Command, CommandSpec } from "effect/cli";
import { defaultConfig } from "../../../packages/contract/src/config.ts";
import { schemaDocuments } from "../../../packages/contract/scripts/generate-schema.ts";
import { tools } from "../../../packages/cli/src/mcp/tools.ts";
import { prd } from "../../../packages/cli/src/commands/index.ts";

export interface ReferencePage {
  readonly slug: string;
  readonly title: string;
  readonly markdown: string;
}

const section = (heading: string, lines: ReadonlyArray<string>) =>
  Array.isReadonlyArrayEmpty(lines) ? [] : Array.appendAll(["", "## " + heading, ""], lines);
const fallbackText = (fallbacks: ReadonlyArray<CommandSpec.Fallback>): string =>
  Array.isReadonlyArrayEmpty(fallbacks)
    ? "—"
    : Array.join(
        Array.map(fallbacks, (fallback) =>
          Match.value(fallback).pipe(
            Match.tagsExhaustive({
              Default: ({ value }) => json(value),
              DefaultEffect: () => "computed at runtime",
              Config: () => "configuration",
              Prompt: () => "interactive prompt",
            }),
          ),
        ),
        ", ",
      );
const metadataOr = <A>(value: A | undefined, fallback: A) =>
  Option.getOrElse(Option.fromUndefinedOr(value), () => fallback);
const repeats = (bounds: CommandSpec.VariadicBounds | undefined) =>
  bounds === undefined
    ? ""
    : ` (repeat ${metadataOr(bounds.min, 0)}–${metadataOr<number | string>(bounds.max, "∞")})`;
const flagsTable = (flags: ReadonlyArray<CommandSpec.Flag>) =>
  Array.isReadonlyArrayEmpty(flags)
    ? []
    : Array.appendAll(
        ["| Flag | Type | Required | Default | Description |", "| --- | --- | --- | --- | --- |"],
        Array.map(
          flags,
          (flag) =>
            `| \`--${flag.name}\` ${Array.join(
              Array.map(flag.aliases, (name) => `${String.length(name) === 1 ? "-" : "--"}${name}`),
              ", ",
            )} | ${cell(flag.typeName + repeats(flag.variadic))} | ${flag.required ? "yes" : "no"} | ${cell(fallbackText(flag.fallbacks))} | ${cell(metadataOr(flag.description, "—"))} |`,
        ),
      );
export const pathsOf = (
  command: Command.Command.Any,
  parent: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<string>> => {
  const path = Array.append(parent, command.name);
  return Array.prepend(
    Array.flatMap(command.subcommands, (g) => Array.flatMap(g.commands, (c) => pathsOf(c, path))),
    path,
  );
};

/** CommandSpec projects parser metadata without executing handlers, fallbacks or prompts. */
export const commandPages = (root: Command.Command.Any) =>
  Effect.sync(() =>
    Array.map(Array.drop(pathsOf(root, []), 1), (path) => {
      const spec = Option.getOrThrow(CommandSpec.resolve(root, path));
      const title = Array.join(path, " ");
      const flags = Array.filter(spec.flags, (flag) => !flag.hidden);
      const local = Array.filter(flags, (flag) => !Predicate.isTagged(flag.scope, "Global"));
      const args = Array.map(spec.arguments, (arg) => {
        const name = arg.variadic === undefined ? arg.name : arg.name + "...";
        return arg.required ? "<" + name + ">" : "[<" + name + ">]";
      });
      const usage = Array.join(
        Array.appendAll(
          Array.appendAll([title], Array.isArrayNonEmpty(local) ? ["[flags]"] : []),
          args,
        ),
        " ",
      );
      const markdown = Array.join(
        Array.flatten([
          [
            "# " + title,
            "",
            metadataOr(spec.description, ""),
            "",
            "## Usage",
            "",
            "```sh",
            usage,
            "```",
          ],
          section(
            "Arguments",
            Array.map(
              spec.arguments,
              (arg) =>
                `- \`${arg.name}\` (${arg.typeName}${repeats(arg.variadic)}). ${metadataOr(arg.description, "")}`,
            ),
          ),
          section("Flags", flagsTable(local)),
          section(
            "Subcommands",
            Array.map(
              spec.subcommands,
              (sub) => `- \`${sub.name}\` ${metadataOr(sub.description, "")}`,
            ),
          ),
          section(
            "Global flags",
            flagsTable(Array.filter(flags, (flag) => Predicate.isTagged(flag.scope, "Global"))),
          ),
        ]),
        "\n",
      );
      return { title, slug: "reference/cli/" + Array.join(Array.drop(path, 1), "/"), markdown };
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
  if (isRecord(node.additionalProperties)) return `map of ${typeOf(node.additionalProperties)}`;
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
      visit(record(variant), String.trimStart(`${path} (variant ${index + 1})`), current, refs),
    );
    if (Predicate.isNotUndefined(node.items))
      visit(record(node.items), path + "[]", undefined, refs);
    // A map's values, such as the per-task limits under `attempts.tasks`, are documented under `<key>`.
    if (Predicate.isObject(node.additionalProperties))
      visit(record(node.additionalProperties), path + ".<key>", undefined, refs);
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
  const title = slug === "trace" ? "Trace response" : `.cairn/${filename}`;
  const page: ReferencePage = {
    slug: `reference/files/${slug}`,
    title,
    markdown: Array.join(
      Array.appendAll(
        [
          `# ${title}`,
          slug === "trace"
            ? "The viewer receives this response from `/api/trace`. Run `prd status --json` to print it locally."
            : "",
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

/** The same registry the MCP server advertises supplies both copies of the tool table. */
export const agentToolsTable = () =>
  Array.join(
    Array.appendAll(
      ["| Tool | CLI command | Effects | Description |", "| --- | --- | --- | --- |"],
      Array.map(
        tools,
        ({ descriptor, command, effects }) =>
          `| \`${descriptor.name}\` | \`${cell(command)}\` | ${Array.join(effects, ", ")} | ${cell(metadataOr(descriptor.description, ""))} |`,
      ),
    ),
    "\n",
  );

export const agentToolsPage = (): ReferencePage => ({
  slug: "agents/tools",
  title: "MCP tools",
  markdown: `# MCP tools\n\n${agentToolsTable()}\n`,
});

export const referencePages = () =>
  Effect.gen(function* () {
    const cli = yield* commandPages(prd);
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
    return Array.append(Array.appendAll(cli, pages), agentToolsPage());
  });
