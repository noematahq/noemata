/**
 * Generates the tag table of AST fragments from the AST types.
 *
 *   pnpm --filter @noemata/clickhouse-sql generate:ast-tags
 *
 * The script reads `src/shared/ast.ts` and writes `artifacts/ast_tags.ts`.
 * `src/shared/ast_tags.test.ts` fails when the two disagree.
 *
 * Every object type reachable from {@link ROOTS} becomes a shape with a tag:
 *
 * - An object type with one required property that is a member of a union
 *   is a variant. Its shape has the name of that property. When the
 *   property holds a plain object, the shape's fields are that object's
 *   properties; otherwise the shape has the one field `value`.
 * - Any other object type is plain. Its shape has the fields of the type and
 *   a name derived from the type's name, or from the shape and field that
 *   hold it when the type is written inline.
 *
 * `span` is not a field: a fragment holds no source offsets. Tags follow the
 * order in which a walk from the roots first reaches each shape.
 *
 * The encoder tells the members of a union apart by their JavaScript type:
 * a string, a boolean, an array or an object. The script rejects a union
 * with two members of one of these types, other than variants, which the
 * encoder tells apart by their property.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { ASTShape, ASTType } from '../src/shared/ast_shape.ts';

/** The first tag of the table; the format keeps the tags below it (`AST_FIRST_DIALECT_TAG`). */
const FIRST_TAG = 8;
/** The most fields of a shape and the most tags (`AST_MAX_FIELDS`, `AST_TAG_BITS`). */
const MAX_FIELDS = 24;
const MAX_TAG = 255;

/** The types a fragment's root can hold, by root name. */
const ROOTS: Readonly<Record<string, string>> = {
  node: 'ClickHouseNode',
  sort: 'ClickHouseSort',
  with_item: 'ClickHouseWithItem',
  named_window: 'ClickHouseNamedWindow',
  grouping_element: 'ClickHouseGroupingElement',
  name: 'ClickHouseIdentifier',
};

/** The shape names of plain types whose derived name is the name of a variant. */
const PLAIN_NAMES: Readonly<Record<string, string>> = {
  ClickHouseIdentifier: 'name',
};

export interface ASTTagTable {
  /** The shape of each tag; the entries below {@link FIRST_TAG} are `null`. */
  shapes: (ASTShape | null)[];
  /** The tag of each variant of each union of variants, by union name and variant name. */
  families: Record<string, Record<string, number>>;
  /** What each root holds, by root name. */
  roots: Record<string, ASTType>;
}

interface Property {
  name: string;
  optional: boolean;
  type: ts.TypeNode;
}

/** An object type: an interface, a type literal, an intersection, or `Record<string, never>`. */
interface ObjectType {
  /** The name of the interface or alias that declares the type; `undefined` for an inline type. */
  name: string | undefined;
  properties: Property[];
  variant: boolean;
}

function snakeCase(name: string): string {
  return name
    .replace(/^ClickHouse/, '')
    .replace(/CTE/g, 'Cte')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

/** Derives the tag table from the source text of `ast.ts`. */
export function generateASTTags(source: string): ASTTagTable {
  const file = ts.createSourceFile('ast.ts', source, ts.ScriptTarget.Latest, true);
  const declarations = new Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>();
  for (const statement of file.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      declarations.set(statement.name.text, statement);
    }
  }

  const objects = new Map<ts.Node, ObjectType>();

  function declared(name: string): ts.InterfaceDeclaration | ts.TypeAliasDeclaration {
    const declaration = declarations.get(name);
    if (declaration === undefined) {
      throw new Error(`ast.ts declares no type ${name}`);
    }
    return declaration;
  }

  /** `type` behind parentheses and aliases, and the name of the outermost alias. */
  function behindAliases(type: ts.TypeNode): { type: ts.Node; alias: string | undefined } {
    let alias: string | undefined;
    let current: ts.Node = type;
    for (;;) {
      if (ts.isParenthesizedTypeNode(current)) {
        current = current.type;
      } else if (
        ts.isTypeReferenceNode(current) &&
        ts.isIdentifier(current.typeName) &&
        current.typeName.text !== 'Record'
      ) {
        const declaration = declared(current.typeName.text);
        alias ??= declaration.name.text;
        current = ts.isTypeAliasDeclaration(declaration) ? declaration.type : declaration;
      } else {
        return { type: current, alias };
      }
    }
  }

  function memberProperties(members: readonly ts.TypeElement[]): Property[] {
    return members.map((member) => {
      if (
        !ts.isPropertySignature(member) ||
        !ts.isIdentifier(member.name) ||
        member.type === undefined
      ) {
        throw new Error(`unsupported member: ${member.getText(file)}`);
      }
      return {
        name: member.name.text,
        optional: member.questionToken !== undefined,
        type: member.type,
      };
    });
  }

  /** The object type that `type` is, or `undefined` when it is another kind of type. */
  function objectType(type: ts.TypeNode): ObjectType | undefined {
    const resolved = behindAliases(type);
    const node = resolved.type;
    const known = objects.get(node);
    if (known !== undefined) {
      return known;
    }
    let properties: Property[];
    if (ts.isInterfaceDeclaration(node)) {
      properties = [];
      for (const clause of node.heritageClauses ?? []) {
        for (const base of clause.types) {
          properties.push(
            ...objectType(ts.factory.createTypeReferenceNode(base.expression.getText(file)))!
              .properties,
          );
        }
      }
      properties.push(...memberProperties(node.members));
    } else if (ts.isTypeLiteralNode(node)) {
      properties = memberProperties(node.members);
    } else if (ts.isIntersectionTypeNode(node)) {
      properties = node.types.flatMap((member) => {
        const object = objectType(member);
        if (object === undefined) {
          throw new Error(`unsupported intersection: ${node.getText(file)}`);
        }
        return object.properties;
      });
    } else if (ts.isTypeReferenceNode(node) && node.getText(file) === 'Record<string, never>') {
      properties = [];
    } else {
      return undefined;
    }
    const object: ObjectType = {
      name: resolved.alias,
      properties: properties.filter((property) => property.name !== 'span'),
      variant: false,
    };
    objects.set(node, object);
    return object;
  }

  /** The members of the union `type`, with the members of nested unions in their place. */
  function unionMembers(type: ts.TypeNode): ts.TypeNode[] {
    const node = behindAliases(type).type;
    return ts.isUnionTypeNode(node) ? node.types.flatMap(unionMembers) : [type];
  }

  // An object type with one required property is a variant when a union holds it.
  const markVariants = (node: ts.Node): void => {
    if (ts.isUnionTypeNode(node)) {
      for (const member of unionMembers(node)) {
        const object = objectType(member);
        if (
          object !== undefined &&
          object.properties.length === 1 &&
          !object.properties[0]!.optional
        ) {
          object.variant = true;
        }
      }
    }
    ts.forEachChild(node, markVariants);
  };
  markVariants(file);

  const shapes: (ASTShape | null)[] = new Array<null>(FIRST_TAG).fill(null);
  const families: Record<string, Record<string, number>> = {};
  const plainTags = new Map<ObjectType, number>();
  const variantTags = new Map<string, { tag: number; payload: string }>();
  const names = new Set<string>();

  function addShape(name: string, form: ASTShape['form']): { tag: number; shape: ASTShape } {
    if (names.has(name)) {
      throw new Error(`two shapes are named ${name}; add a name to PLAIN_NAMES`);
    }
    names.add(name);
    const shape = { name, form, fields: [] as string[], types: [] as ASTType[] };
    const tag = shapes.push(shape) - 1;
    if (tag > MAX_TAG) {
      throw new Error(`the table holds more than ${MAX_TAG} tags`);
    }
    return { tag, shape };
  }

  function addFields(shape: ASTShape, properties: readonly Property[]): void {
    if (properties.length > MAX_FIELDS) {
      throw new Error(`shape ${shape.name} holds more than ${MAX_FIELDS} fields`);
    }
    for (const property of properties) {
      (shape.fields as string[]).push(property.name);
      (shape.types as ASTType[]).push(typeOf(property.type, `${shape.name}_${property.name}`));
    }
  }

  function shapeTag(object: ObjectType, path: string): number {
    if (!object.variant) {
      const known = plainTags.get(object);
      if (known !== undefined) {
        return known;
      }
      const derived = object.name === undefined ? path : snakeCase(object.name);
      const { tag, shape } = addShape(
        (object.name !== undefined ? PLAIN_NAMES[object.name] : undefined) ?? derived,
        'plain',
      );
      plainTags.set(object, tag);
      addFields(shape, object.properties);
      return tag;
    }
    const property = object.properties[0]!;
    const payloadText = property.type.getText(file).replace(/\s+/g, ' ');
    const known = variantTags.get(property.name);
    if (known !== undefined) {
      if (known.payload !== payloadText) {
        throw new Error(`two variants named ${property.name} hold different types`);
      }
      return known.tag;
    }
    const payload = objectType(property.type);
    const inline = payload !== undefined && !payload.variant;
    const { tag, shape } = addShape(property.name, inline ? 'fields' : 'value');
    variantTags.set(property.name, { tag, payload: payloadText });
    if (inline) {
      addFields(shape, payload.properties);
    } else {
      (shape.fields as string[]).push('value');
      (shape.types as ASTType[]).push(typeOf(property.type, property.name));
    }
    return tag;
  }

  function typeOf(type: ts.TypeNode, path: string): ASTType {
    const { type: node, alias } = behindAliases(type);
    if (ts.isUnionTypeNode(node)) {
      const members: ASTType[] = [];
      const variants: Record<string, number> = {};
      for (const member of unionMembers(type)) {
        const object = objectType(member);
        if (object?.variant === true) {
          variants[object.properties[0]!.name] = shapeTag(object, path);
          continue;
        }
        const memberType = typeOf(member, path);
        if (!members.some((known) => JSON.stringify(known) === JSON.stringify(memberType))) {
          members.push(memberType);
        }
      }
      const variantTagsOfUnion = Object.values(variants);
      if (variantTagsOfUnion.length === 1) {
        members.push({ record: variantTagsOfUnion[0]! });
      } else if (variantTagsOfUnion.length > 1) {
        if (alias === undefined) {
          throw new Error(`a union of variants at ${path} has no name`);
        }
        const family = snakeCase(alias);
        families[family] = variants;
        members.push({ family });
      }
      const kinds = new Set<string>();
      for (const member of members) {
        const kind = typeof member === 'string' ? member : 'list' in member ? 'array' : 'object';
        if (kinds.has(kind)) {
          throw new Error(
            `the union of ${path} has two members that are each ${kind === 'object' || kind === 'array' ? `an ${kind}` : `a ${kind}`}, which the encoder cannot tell apart`,
          );
        }
        kinds.add(kind);
      }
      return members.length === 1 ? members[0]! : { union: members };
    }
    if (ts.isArrayTypeNode(node)) {
      return { list: typeOf(node.elementType, path) };
    }
    if (node.kind === ts.SyntaxKind.StringKeyword) {
      return 'string';
    }
    if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
      return 'string';
    }
    if (node.kind === ts.SyntaxKind.BooleanKeyword) {
      return 'boolean';
    }
    if (node.kind === ts.SyntaxKind.NumberKeyword) {
      return 'integer';
    }
    const object = objectType(type);
    if (object === undefined) {
      throw new Error(`unsupported type at ${path}: ${type.getText(file)}`);
    }
    return { record: shapeTag(object, path) };
  }

  const roots: Record<string, ASTType> = {};
  for (const [root, name] of Object.entries(ROOTS)) {
    declared(name);
    roots[root] = typeOf(ts.factory.createTypeReferenceNode(name), root);
  }
  return { shapes, families, roots };
}

/** The source text of `artifacts/ast_tags.ts` for `table`, before formatting. */
function renderASTTags(table: ASTTagTable): string {
  const lines = [
    '// Generated by scripts/generate_ast_tags.ts from src/shared/ast.ts. Do not edit.',
    "import type { ASTShape, ASTType } from '../src/shared/ast_shape.ts';",
    '',
    '/** The tag of each shape, by shape name. */',
    'export const AST_TAG = {',
  ];
  table.shapes.forEach((shape, tag) => {
    if (shape !== null) {
      lines.push(`  ${shape.name}: ${tag},`);
    }
  });
  lines.push('} as const;', '');
  for (const shape of table.shapes) {
    if (shape !== null && shape.fields.length > 0) {
      lines.push(
        `/** The field indexes of the \`${shape.name}\` shape. */`,
        `export const ${shape.name.toUpperCase()} = {`,
        ...shape.fields.map((field, index) => `  ${field}: ${index},`),
        '} as const;',
        '',
      );
    }
  }
  lines.push(
    '/** The shape of each tag; the format keeps the tags that have no shape here. */',
    `export const AST_SHAPES: readonly (ASTShape | null)[] = ${JSON.stringify(table.shapes)};`,
    '',
    '/** The tag of each variant of each union of variants, by union name and variant name. */',
    `export const AST_FAMILIES = ${JSON.stringify(table.families)} as const satisfies Record<string, Record<string, number>>;`,
    '',
    "/** What a fragment's root holds, by root name. */",
    `export const AST_ROOTS = ${JSON.stringify(table.roots)} as const satisfies Record<string, ASTType>;`,
    '',
  );
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { format, resolveConfig } = await import('prettier');
  const source = new URL('../src/shared/ast.ts', import.meta.url);
  const target = fileURLToPath(new URL('../artifacts/ast_tags.ts', import.meta.url));
  const text = renderASTTags(generateASTTags(readFileSync(source, 'utf8')));
  writeFileSync(target, await format(text, { ...(await resolveConfig(target)), filepath: target }));
}
