import type {
  BindingPattern,
  BindingRestElement,
  ExportDefaultDeclarationKind,
  Statement,
} from "@oxc-project/types";
import { Array, Option, Predicate } from "effect";
import { parseSync } from "oxc-parser";

/** The names a binding pattern binds: not a key, a computed key or a default, only the bindings. */
const boundBy = (pattern: BindingPattern | BindingRestElement): ReadonlyArray<string> =>
  pattern.type === "Identifier"
    ? [pattern.name]
    : pattern.type === "ObjectPattern"
      ? Array.flatMap(pattern.properties, (property) =>
          boundBy(property.type === "Property" ? property.value : property),
        )
      : pattern.type === "ArrayPattern"
        ? Array.flatMap(pattern.elements, (element) =>
            Predicate.isNull(element) ? [] : boundBy(element),
          )
        : pattern.type === "AssignmentPattern"
          ? boundBy(pattern.left)
          : boundBy(pattern.argument);

/** The names a declaration declares. An import alias or `declare global` declares none. */
const declaredBy = (node: Statement | ExportDefaultDeclarationKind): ReadonlyArray<string> =>
  node.type === "VariableDeclaration"
    ? Array.flatMap(node.declarations, ({ id }) => boundBy(id))
    : node.type === "FunctionDeclaration" ||
        node.type === "TSDeclareFunction" ||
        node.type === "ClassDeclaration" ||
        node.type === "TSTypeAliasDeclaration" ||
        node.type === "TSInterfaceDeclaration" ||
        node.type === "TSEnumDeclaration"
      ? Option.toArray(Option.map(Option.fromNullOr(node.id), ({ name }) => name))
      : node.type === "TSModuleDeclaration" && node.id.type === "Identifier"
        ? [node.id.name]
        : [];

const topLevelOf = (statement: Statement): ReadonlyArray<string> =>
  statement.type === "ExportNamedDeclaration"
    ? Option.match(Option.fromNullOr(statement.declaration), {
        onNone: () => [],
        onSome: declaredBy,
      })
    : statement.type === "ExportDefaultDeclaration"
      ? declaredBy(statement.declaration)
      : declaredBy(statement);

/**
 * The names a JavaScript or TypeScript file, JSX included, declares at its top level, in order,
 * each once: each variable, function, class, interface, type alias, enum and namespace, exported or
 * not, with every name a binding pattern binds (`spec.planning.conflict-ordering`). The file is
 * parsed by oxc, as `path`'s extension says; what follows a syntax error it cannot recover from
 * is not read.
 */
export const declarationsOf = (path: string, source: string): ReadonlyArray<string> =>
  Array.dedupe(Array.flatMap(parseSync(path, source).program.body, topLevelOf));
