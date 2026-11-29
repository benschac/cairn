import type {
  BindingPattern,
  BindingRestElement,
  ExportDefaultDeclarationKind,
  FormalParameterRest,
  Node,
  Statement,
} from "@oxc-project/types";
import type { Declaration } from "@prddd/core/separable";
import { Array, HashSet, Option, Predicate } from "effect";
import { parseSync, visitorKeys } from "oxc-parser";

/** The names a binding pattern binds: not a key, a computed key or a default, only the bindings. */
const boundBy = (
  pattern: BindingPattern | BindingRestElement | FormalParameterRest,
): ReadonlyArray<string> =>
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

/** Oxc's visitor keys list AST children only, excluding comments, raw source and metadata. */
const childrenAt = (node: Node, key: string): ReadonlyArray<Node> => {
  const child: unknown = Predicate.hasProperty(node, key) ? node[key] : undefined;
  return Array.filter(Array.isArray(child) ? child : [child], (value): value is Node =>
    Predicate.hasProperty(value, "type"),
  );
};

/** Noncomputed keys and selectors are names on an object or type, not lexical references. */
const referenceAt = (node: Node, key: string) =>
  key !== "id" &&
  key !== "label" &&
  !(key === "key" && !("computed" in node && node.computed)) &&
  !(key === "property" && node.type === "MemberExpression" && !node.computed) &&
  !(key === "right" && node.type === "TSQualifiedName") &&
  !(key === "name" && node.type === "TSTypeParameter");

const localNames = (node: Node, type: boolean): ReadonlyArray<string> => {
  const params =
    "params" in node && ("returnType" in node || "body" in node)
      ? Array.flatMap(node.params, (p) =>
          boundBy(p.type === "TSParameterProperty" ? p.parameter : p),
        )
      : [];
  const generics =
    "typeParameters" in node && node.typeParameters?.type === "TSTypeParameterDeclaration"
      ? Array.map(node.typeParameters.params, (p) => p.name.name)
      : [];
  const block = node.type === "BlockStatement" || node.type === "TSModuleBlock" ? node.body : [];
  const declarations = Array.flatMap(block, (s) => {
    const statement = s.type === "ExportNamedDeclaration" ? s.declaration : s;
    if (Predicate.isNull(statement) || statement.type === "ExpressionStatement") return [];
    const typeOnly =
      statement.type === "TSTypeAliasDeclaration" || statement.type === "TSInterfaceDeclaration";
    const both =
      statement.type === "ClassDeclaration" ||
      statement.type === "TSModuleDeclaration" ||
      statement.type === "TSEnumDeclaration";
    return both || typeOnly === type ? declaredBy(statement) : [];
  });
  if (type)
    return Array.appendAll(declarations, node.type === "TSMappedType" ? [node.key.name] : generics);
  const locals =
    node.type === "BlockStatement" || node.type === "TSModuleBlock"
      ? declarations
      : node.type === "CatchClause" && Predicate.isNotNull(node.param)
        ? boundBy(node.param)
        : node.type === "ForStatement" && node.init?.type === "VariableDeclaration"
          ? declaredBy(node.init)
          : (node.type === "ForInStatement" || node.type === "ForOfStatement") &&
              node.left.type === "VariableDeclaration"
            ? declaredBy(node.left)
            : (node.type === "FunctionExpression" || node.type === "ClassExpression") &&
                Predicate.isNotNull(node.id)
              ? [node.id.name]
              : [];
  return Array.appendAll(params, locals);
};

const referencesOf = (
  node: Node,
  visible: HashSet.HashSet<string>,
  visibleTypes: HashSet.HashSet<string>,
  type = false,
  reference = true,
): ReadonlyArray<string> => {
  const names = Array.reduce(localNames(node, false), visible, (remaining, local) =>
    HashSet.remove(remaining, local),
  );
  const types = Array.reduce(localNames(node, true), visibleTypes, (remaining, local) =>
    HashSet.remove(remaining, local),
  );
  const keys: ReadonlyArray<string> = Option.getOrElse(
    Option.fromUndefinedOr(visitorKeys[node.type]),
    () => [],
  );
  const children = Array.flatMap(keys, (key) =>
    Array.flatMap(childrenAt(node, key), (child) =>
      referencesOf(
        child,
        names,
        types,
        node.type === "TSTypeReference" ||
          node.type === "TSInterfaceHeritage" ||
          node.type === "TSClassImplements" ||
          (node.type === "TSQualifiedName" && type),
        referenceAt(node, key) &&
          (reference ||
            !(
              node.type === "ObjectPattern" ||
              node.type === "ArrayPattern" ||
              (node.type === "Property" && key === "value") ||
              (node.type === "AssignmentPattern" && key === "left") ||
              (node.type === "RestElement" && key === "argument")
            )) &&
          (child.type !== "JSXIdentifier" ||
            (node.type === "JSXMemberExpression" && key === "object") ||
            ((node.type === "JSXOpeningElement" || node.type === "JSXClosingElement") &&
              key === "name" &&
              !/^[a-z]|-/u.test(child.name))),
      ),
    ),
  );
  const lexical = node.type === "Identifier" || node.type === "JSXIdentifier";
  return reference && lexical && HashSet.has(type ? types : names, node.name)
    ? Array.prepend(children, node.name)
    : children;
};

/** Collect direct in-file references. Core computes reachability from these edges. */
export const shapeOf = (path: string, source: string): ReadonlyArray<Declaration> | undefined => {
  const { program, errors } = parseSync(path, source);
  if (Array.isReadonlyArrayNonEmpty(errors) && Array.isReadonlyArrayEmpty(program.body))
    return undefined;
  const names = Array.dedupe(Array.flatMap(program.body, topLevelOf));
  const visible = HashSet.fromIterable(names);
  const rows = Array.flatMap(program.body, (statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    const units: ReadonlyArray<{ readonly node: Node; readonly owned: ReadonlyArray<string> }> =
      declaration?.type === "VariableDeclaration"
        ? Array.map(declaration.declarations, (node) => ({ node, owned: boundBy(node.id) }))
        : [{ node: statement, owned: topLevelOf(statement) }];
    return Array.flatMap(units, ({ node, owned }) => {
      if (Array.isReadonlyArrayEmpty(owned)) return [];
      const references = Array.dedupe(referencesOf(node, visible, visible));
      return Array.map(owned, (name) => ({
        name,
        uses: Array.filter(references, (ref) => ref !== name),
      }));
    });
  });
  const byName = Array.groupBy(rows, (row) => row.name);
  return Array.map(names, (name) => ({
    name,
    uses: Array.dedupe(
      Array.flatMap(
        Option.getOrElse(Option.fromUndefinedOr(byName[name]), () => []),
        (row) => row.uses,
      ),
    ),
  }));
};
