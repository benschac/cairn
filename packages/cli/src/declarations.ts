import type {
  BindingIdentifier,
  BindingPattern,
  BindingRestElement,
  ExportDefaultDeclarationKind,
  FormalParameterRest,
  Node,
  Statement,
  TSTypeName,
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

/** The names a namespace name nests: `["A", "B"]` for `namespace A.B`. */
const pathOf = (name: BindingIdentifier | TSTypeName): ReadonlyArray<string> =>
  name.type === "TSQualifiedName"
    ? Array.append(pathOf(name.left), name.right.name)
    : name.type === "Identifier"
      ? [name.name]
      : [];

/** The root a namespace name declares: `A` for `namespace A.B`. */
const rootOf = (name: BindingIdentifier | TSTypeName): ReadonlyArray<string> =>
  Array.take(pathOf(name), 1);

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
      : node.type === "TSModuleDeclaration" && node.kind !== "global" && node.id.type !== "Literal"
        ? rootOf(node.id)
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
  node.type !== "MetaProperty" &&
  !(key === "parameters" && node.type === "TSIndexSignature") &&
  !(key === "exported" && node.type === "ExportSpecifier") &&
  !(key === "name" && node.type === "TSTypeParameter");

const fieldsOf = (node: Node): ReadonlyArray<string> =>
  Option.getOrElse(Option.fromUndefinedOr(visitorKeys[node.type]), () => []);

const declarationOf = (statement: Statement) =>
  statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
    ? statement.declaration
    : statement;

const bindingsOf = (statements: ReadonlyArray<Statement>, type: boolean) =>
  Array.flatMap(statements, (s) => {
    const statement = declarationOf(s);
    if (Predicate.isNull(statement)) return [];
    const typeOnly =
      statement.type === "TSTypeAliasDeclaration" || statement.type === "TSInterfaceDeclaration";
    const both =
      statement.type === "ClassDeclaration" ||
      statement.type === "TSModuleDeclaration" ||
      statement.type === "TSEnumDeclaration";
    return both || typeOnly === type ? declaredBy(statement) : [];
  });

const functionScope = (node: Node) => "params" in node && "body" in node;

/** Collect bindings hoisted across a subtree without crossing the next scope that owns them. */
const subtreeNames = (root: Node, kind: "var" | "infer"): ReadonlyArray<string> => {
  const pending = [root];
  const found: string[] = [];
  // loop: walk nested syntax without consuming the JavaScript call stack.
  while (Array.isArrayNonEmpty(pending)) {
    const node = Array.lastNonEmpty(pending);
    pending.pop();
    if (
      (kind === "var" && (functionScope(node) || node.type === "StaticBlock")) ||
      (kind === "infer" && node.type === "TSConditionalType")
    )
      continue;
    if (kind === "var" && node.type === "VariableDeclaration" && node.kind === "var")
      found.push(...declaredBy(node));
    if (kind === "infer" && node.type === "TSInferType") found.push(node.typeParameter.name.name);
    Array.forEach(fieldsOf(node), (key) =>
      Array.forEach(childrenAt(node, key), (child) => {
        pending.push(child);
      }),
    );
  }
  return found;
};

const localNames = (node: Node, type: boolean): ReadonlyArray<string> => {
  const params =
    "params" in node && ("returnType" in node || "body" in node)
      ? Array.flatMap(node.params, (p) =>
          boundBy(p.type === "TSParameterProperty" ? p.parameter : p),
        )
      : [];
  const generics =
    "typeParameters" in node &&
    Predicate.isNotNullish(node.typeParameters) &&
    node.typeParameters.type === "TSTypeParameterDeclaration"
      ? Array.map(node.typeParameters.params, (p) => p.name.name)
      : [];
  const block =
    node.type === "BlockStatement" || node.type === "TSModuleBlock" || node.type === "StaticBlock"
      ? node.body
      : node.type === "SwitchStatement"
        ? Array.flatMap(node.cases, (c) => c.consequent)
        : [];
  const declarations = bindingsOf(block, type);
  if (type) {
    if (node.type === "ClassExpression" && Predicate.isNotNull(node.id))
      return Array.prepend(generics, node.id.name);
    return Array.appendAll(declarations, node.type === "TSMappedType" ? [node.key.name] : generics);
  }
  if (node.type === "TSEnumBody")
    return Array.flatMap(node.members, ({ id }) =>
      id.type === "Identifier" ? [id.name] : id.type === "Literal" ? [id.value] : [],
    );
  const locals = Array.isReadonlyArrayNonEmpty(block)
    ? declarations
    : node.type === "CatchClause" && Predicate.isNotNull(node.param)
      ? boundBy(node.param)
      : node.type === "ForStatement" &&
          Predicate.isNotNull(node.init) &&
          node.init.type === "VariableDeclaration"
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

interface Scope {
  readonly values: HashSet.HashSet<string>;
  readonly types: HashSet.HashSet<string>;
}

const without = (names: HashSet.HashSet<string>, bindings: ReadonlyArray<string>) =>
  Array.reduce(bindings, names, (remaining, local) => HashSet.remove(remaining, local));

interface Frame {
  readonly node: Node;
  readonly scope: Scope;
  readonly decoratorScope: Scope;
  readonly type: boolean;
  readonly reference: boolean;
}

const childReference = ({ node, reference }: Frame, key: string, child: Node) =>
  referenceAt(node, key) &&
  (reference ||
    !(
      node.type === "ObjectPattern" ||
      node.type === "ArrayPattern" ||
      node.type === "TSQualifiedName" ||
      (node.type === "Property" && key === "value") ||
      (node.type === "AssignmentPattern" && key === "left") ||
      (node.type === "RestElement" && key === "argument")
    )) &&
  (child.type !== "JSXIdentifier" ||
    (node.type === "JSXMemberExpression" && key === "object") ||
    ((node.type === "JSXOpeningElement" || node.type === "JSXClosingElement") &&
      key === "name" &&
      !/^[a-z]|-/u.test(child.name)));

const referencesOf = (root: Node, initial: Scope): ReadonlyArray<string> => {
  const pending: Frame[] = [
    { node: root, scope: initial, decoratorScope: initial, type: false, reference: true },
  ];
  const found: string[] = [];
  // loop: carry bindings down arbitrarily deep expressions without recursive calls.
  while (Array.isArrayNonEmpty(pending)) {
    const frame = Array.lastNonEmpty(pending);
    pending.pop();
    const { node, scope, type, reference } = frame;
    if (
      reference &&
      (node.type === "Identifier" || node.type === "JSXIdentifier") &&
      HashSet.has(type ? scope.types : scope.values, node.name)
    )
      found.push(node.name);
    const inner = {
      values: without(scope.values, localNames(node, false)),
      types: without(scope.types, localNames(node, true)),
    };
    const children = Array.flatMap(fieldsOf(node), (key) => {
      if (node.type === "TSImportType" && key === "qualifier") return [];
      let nested: Scope = inner;
      if (key === "discriminant" && node.type === "SwitchStatement") nested = scope;
      if (key === "decorators") nested = frame.decoratorScope;
      if (key === "body" && functionScope(node)) {
        const vars = Array.flatMap(childrenAt(node, key), (body) => subtreeNames(body, "var"));
        nested = { values: without(inner.values, vars), types: inner.types };
      }
      if (key === "trueType" && node.type === "TSConditionalType")
        nested = {
          values: inner.values,
          types: without(inner.types, subtreeNames(node.extendsType, "infer")),
        };
      return Array.map(childrenAt(node, key), (child): Frame => ({
        node: child,
        scope: nested,
        // Only parameter decorators are evaluated outside the function's parameter bindings.
        decoratorScope:
          key === "params" && functionScope(node)
            ? scope
            : node.type === "TSParameterProperty" && key === "parameter"
              ? frame.decoratorScope
              : nested,
        type:
          node.type === "TSTypeReference" ||
          node.type === "TSInterfaceHeritage" ||
          node.type === "TSClassImplements" ||
          (node.type === "TSQualifiedName" && type),
        reference: childReference(frame, key, child),
      }));
    });
    Array.forEach(Array.reverse(children), (child) => {
      pending.push(child);
    });
  }
  return found;
};

/** Collect direct in-file references. Core computes reachability from these edges. */
export const shapeOf = (path: string, source: string): ReadonlyArray<Declaration> | undefined => {
  const { program, errors } = parseSync(path, source);
  if (Array.isReadonlyArrayNonEmpty(errors) && Array.isReadonlyArrayEmpty(program.body))
    return undefined;
  const names = Array.dedupe(Array.flatMap(program.body, topLevelOf));
  const visible = {
    values: HashSet.fromIterable(bindingsOf(program.body, false)),
    types: HashSet.fromIterable(bindingsOf(program.body, true)),
  };
  const namespaceExports = Array.groupBy(
    Array.flatMap(program.body, (s) => {
      const declaration = declarationOf(s);
      return Predicate.isNotNull(declaration) &&
        declaration.type === "TSModuleDeclaration" &&
        declaration.id.type !== "Literal" &&
        Predicate.isNotNull(declaration.body)
        ? [
            {
              name: Array.join(pathOf(declaration.id), "."),
              statements: Array.filter(
                declaration.body.body,
                (member) => member.type === "ExportNamedDeclaration",
              ),
            },
          ]
        : [];
    }),
    (ns) => ns.name,
  );
  const rows = Array.flatMap(program.body, (statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    const units: ReadonlyArray<{ readonly node: Node; readonly owned: ReadonlyArray<string> }> =
      Predicate.isNotNull(declaration) && declaration.type === "VariableDeclaration"
        ? Array.map(declaration.declarations, (node) => ({ node, owned: boundBy(node.id) }))
        : [{ node: statement, owned: topLevelOf(statement) }];
    return Array.flatMap(units, ({ node, owned }) => {
      if (Array.isReadonlyArrayEmpty(owned)) return [];
      // A bare name in `namespace A.B` resolves against the exports of `A` and of `A.B` first.
      const nesting =
        Predicate.isNotNull(declaration) &&
        declaration.type === "TSModuleDeclaration" &&
        declaration.id.type !== "Literal"
          ? pathOf(declaration.id)
          : [];
      const shared = Array.flatMap(nesting, (_, i) =>
        Array.flatMap(
          Option.getOrElse(
            Option.fromUndefinedOr(namespaceExports[Array.join(Array.take(nesting, i + 1), ".")]),
            () => [],
          ),
          (ns) => ns.statements,
        ),
      );
      const references = Array.dedupe(
        referencesOf(node, {
          values: without(visible.values, bindingsOf(shared, false)),
          types: without(visible.types, bindingsOf(shared, true)),
        }),
      );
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
