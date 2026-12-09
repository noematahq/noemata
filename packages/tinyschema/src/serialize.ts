import type {
  JSONSchemaDocument,
  JSONSchemaDraft,
  JSONSchemaFragmentBase,
  JSONSchemaType,
} from './json_schema.ts';
import type { Document } from './document.ts';
import type { DefinitionSchema, Schema, SchemaBase, SchemaData } from './schema.ts';
import { isDefinitionSchema, isLazySchema, isSchemaBase } from './schema.ts';
import { TAGGED_UNION_SYMBOL, type TaggedUnionSchema } from './tagged_union.ts';
import { UnresolvedSchemaError } from './unresolved_schema_error.ts';
import { UnsatisfiableSchemaError } from './unsatisfiable_schema_error.ts';
import { GenericSchema } from './generic_schema.ts';
import { GenericSchemaError } from './generic_schema_error.ts';
import { DuplicateDefinitionError } from './duplicate_definition_error.ts';
import { assertNoDynamicKeywords } from './unsupported_schema_keyword_error.ts';
import { lowerTupleKeywords } from './lower_tuple_keywords.ts';
import { visitSchema } from './visit_schema.ts';

/** Returns the definition's owner when it differs from the current document. */
function foreignOwner(def: DefinitionSchema, ctx: SerializationContext): Document | undefined {
  const owner = def.owner;
  return ctx.currentDoc && owner && owner !== ctx.currentDoc ? owner : undefined;
}

/** The cross-document `$ref` URI for a definition owned by `owner`. */
function crossDocRef(owner: Document, name: string): string {
  return `${owner.$id}#/$defs/${escapePointer(name)}`;
}

function escapePointer(name: string): string {
  return name.replace(/~/g, '~0').replace(/\//g, '~1');
}

interface SerializationContext {
  definitions: Map<string, SchemaBase>;
  definitionNames: Map<DefinitionSchema, string>;
  reservedNames: Set<string>;
  genericDepth: number;
  visiting: Set<SchemaBase>;
  /** Current document. Definitions owned by other documents serialize as cross-document `$ref`s. */
  currentDoc?: Document;
  /** Documents referenced by foreign-owned definitions. */
  dependencies?: Set<Document>;
}

/** Allocates local names by identity, including helpers built by different generic applications. */
function collectDefinition(
  schema: DefinitionSchema,
  ctx: SerializationContext,
  depth: number,
): void {
  if (ctx.definitionNames.has(schema)) {
    return;
  }
  let name = schema.name;
  let suffix = 2;
  const owned = ctx.currentDoc !== undefined && schema.owner === ctx.currentDoc;
  if (owned && ctx.definitions.has(name)) {
    throw new DuplicateDefinitionError(name, ctx.currentDoc!.$id);
  }
  while (ctx.definitions.has(name) || (!owned && ctx.reservedNames.has(name))) {
    name = `${schema.name}_${suffix++}`;
  }
  ctx.definitionNames.set(schema, name);

  let inner = schema.getInnerSchema();
  let generic = schema instanceof GenericSchema ? schema : null;
  // An explicit definition supplies the application's name without an extra alias.
  if (inner instanceof GenericSchema && !ctx.definitionNames.has(inner)) {
    ctx.definitionNames.set(inner, name);
    generic = inner;
    inner = inner.getInnerSchema();
  }
  ctx.definitions.set(name, inner);

  if (generic && ctx.genericDepth >= 64) {
    throw new GenericSchemaError(
      `ts.generic ${generic.name} exceeds 64 nested applications. Recursive calls must reuse argument schema objects.`,
    );
  }
  if (generic) {
    ctx.genericDepth++;
  }
  try {
    collectDefinitions(inner, ctx, depth + 1);
  } finally {
    if (generic) {
      ctx.genericDepth--;
    }
  }
}

function isTaggedUnion(value: unknown): value is TaggedUnionSchema {
  return isSchemaBase(value) && TAGGED_UNION_SYMBOL in value;
}

/**
 * Recursively traverse a value to collect all named definitions.
 */
const MAX_COLLECT_DEPTH = 2000;

function collectFromValue(value: unknown, ctx: SerializationContext, depth: number): void {
  if (depth > MAX_COLLECT_DEPTH) {
    throw new Error(
      `Schema serialization exceeded max depth (${MAX_COLLECT_DEPTH}). ` +
        `This usually means you have a recursive schema that is missing a named definition boundary ` +
        `(use ts.def(...) / a Definition to introduce a $ref).`,
    );
  }
  if (isSchemaBase(value)) {
    collectDefinitions(value, ctx, depth + 1);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectFromValue(item, ctx, depth + 1);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) {
      collectFromValue(v, ctx, depth + 1);
    }
  }
}

function collectDefinitions(
  schema: SchemaBase | JSONSchemaFragmentBase,
  ctx: SerializationContext,
  depth = 0,
): void {
  if (depth > MAX_COLLECT_DEPTH) {
    throw new Error(
      `Schema serialization exceeded max depth (${MAX_COLLECT_DEPTH}). ` +
        `This usually means you have a recursive schema that is missing a named definition boundary ` +
        `(use ts.def(...) / a Definition to introduce a $ref).`,
    );
  }
  if (!isSchemaBase(schema)) {
    // For plain JSON Schema fragments, recursively search for embedded SchemaBase instances
    for (const value of Object.values(schema)) {
      collectFromValue(value, ctx, depth + 1);
    }
    return;
  }
  if (ctx.visiting.has(schema)) {
    return;
  }
  ctx.visiting.add(schema);

  if (isLazySchema(schema)) {
    const resolved = schema.resolve();
    collectDefinitions(resolved, ctx, depth + 1);
    ctx.visiting.delete(schema);
    return;
  }

  if (isDefinitionSchema(schema)) {
    const owner = foreignOwner(schema, ctx);
    if (owner) {
      // Record the dependency without collecting definitions owned by that document.
      ctx.dependencies?.add(owner);
      ctx.visiting.delete(schema);
      return;
    }
    collectDefinition(schema, ctx, depth);
    ctx.visiting.delete(schema);
    return;
  }

  if (isTaggedUnion(schema)) {
    // Each variant's wrapper schema is collected so its $def is emitted.
    for (const variant of schema.getVariants()) {
      collectDefinitions(variant.wrapper, ctx, depth + 1);
    }
    ctx.visiting.delete(schema);
    return;
  }

  // Recursively collect from all data values
  for (const value of Object.values(schema.getData())) {
    collectFromValue(value, ctx, depth + 1);
  }

  ctx.visiting.delete(schema);
}

/**
 * Recursively serialize a value, converting any SchemaBase instances to JSON
 * Schema. `path` names the position within the schema (e.g. `properties.foo`)
 * included in unresolved-slot errors.
 */
function serializeValue(value: unknown, ctx: SerializationContext, path: string): unknown {
  if (value === undefined) {
    throw new UnresolvedSchemaError(
      `Schema serialization reached an undefined value at "${path}". A referenced ` +
        `schema was undefined at construction time — most likely a circular module ` +
        `import that wasn't deferred. Wrap the reference in ts.lazy(() => ...).`,
    );
  }
  if (isSchemaBase(value)) {
    return serializeSchema(value, ctx);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => serializeValue(item, ctx, `${path}[${index}]`));
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = serializeValue(v, ctx, path ? `${path}.${k}` : k);
    }
    return result;
  }
  return value;
}

/** Checks whether a schema contains only a flattenable combinator. */
function isOnlyCombinator(
  schema: unknown,
  combinator: 'allOf' | 'anyOf',
): schema is { [K in typeof combinator]: unknown[] } {
  if (schema === null || typeof schema !== 'object') {
    return false;
  }
  const keys = Object.keys(schema);
  return (
    keys.length === 1 && keys[0] === combinator && Array.isArray(Reflect.get(schema, combinator))
  );
}

/** Flattens nested allOf or anyOf groups of the same type. */
function flattenCombinator(schemas: unknown[], combinator: 'allOf' | 'anyOf'): unknown[] {
  const flattened: unknown[] = [];
  for (const schema of schemas) {
    if (isOnlyCombinator(schema, combinator)) {
      flattened.push(...flattenCombinator(schema[combinator], combinator));
    } else {
      flattened.push(schema);
    }
  }
  return flattened;
}

/**
 * Serializes each single-key variant under `dependentSchemas`. The result
 * accepts exactly one discriminator key.
 */
function serializeTaggedUnion(
  schema: TaggedUnionSchema,
  ctx: SerializationContext,
): JSONSchemaType {
  ctx.visiting.add(schema);
  try {
    const variants = schema.getVariants();
    const dependentSchemas: Record<string, JSONSchemaType> = {};
    const keys: string[] = [];
    for (const variant of variants) {
      keys.push(variant.key);
      // `ts.taggedUnion` validates each wrapper when it is constructed.
      dependentSchemas[variant.key] = serializeSchema(variant.wrapper, ctx);
    }
    return {
      type: 'object',
      minProperties: 1,
      maxProperties: 1,
      propertyNames: { type: 'string', enum: keys },
      dependentSchemas,
    };
  } finally {
    ctx.visiting.delete(schema);
  }
}

/** Adds completion ordering hints to required properties that lack one. */
function annotateRequiredFirst(result: Record<string, unknown>): void {
  const { type, properties, required } = result;
  if (
    type !== 'object' ||
    properties === null ||
    typeof properties !== 'object' ||
    !Array.isArray(required)
  ) {
    return;
  }
  const props = properties as Record<string, unknown>;
  for (const key of required) {
    if (typeof key !== 'string') {
      continue;
    }
    const propSchema = props[key];
    if (propSchema !== null && typeof propSchema === 'object') {
      const annotated = propSchema as { suggestSortText?: string };
      annotated.suggestSortText ??= `0_${key}`;
    }
  }
}

function serializeSchema(
  schema: SchemaBase | JSONSchemaFragmentBase,
  ctx: SerializationContext,
): JSONSchemaType {
  if (!isSchemaBase(schema)) {
    // For plain JSON Schema fragments, recursively serialize any embedded SchemaBase instances
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) {
      result[key] = serializeValue(value, ctx, key);
    }
    return result as JSONSchemaType;
  }

  if (isLazySchema(schema)) {
    return serializeSchema(schema.resolve(), ctx);
  }

  if (isDefinitionSchema(schema)) {
    const owner = foreignOwner(schema, ctx);
    if (owner) {
      ctx.dependencies?.add(owner);
      return { $ref: crossDocRef(owner, schema.name) };
    }
    return { $ref: `#/$defs/${escapePointer(ctx.definitionNames.get(schema)!)}` };
  }

  if (isTaggedUnion(schema)) {
    return serializeTaggedUnion(schema, ctx);
  }

  const data: SchemaData = schema.getData();
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(data)) {
    result[key] = serializeValue(value, ctx, key);
  }

  // Each oneOf group must retain its own exactly-one check when alternatives overlap.
  for (const combinator of ['allOf', 'anyOf'] as const) {
    if (Array.isArray(result[combinator])) {
      result[combinator] = flattenCombinator(result[combinator], combinator);
    }
  }

  annotateRequiredFirst(result);
  dropEmptyProperties(result);

  return result as JSONSchemaType;
}

/** Removes empty `properties` maps when no `required` properties refer to them. */
function dropEmptyProperties(result: Record<string, unknown>): void {
  const { type, properties, required } = result;
  // Keep object type information used by the satisfiability check.
  if (type !== 'object' || required !== undefined) {
    return;
  }
  if (properties !== null && typeof properties === 'object' && isEmpty(properties)) {
    delete result.properties;
  }
}

/** True when the object has no own enumerable keys, without allocating them. */
function isEmpty(value: object): boolean {
  for (const _key in value) {
    return false;
  }
  return true;
}

/** Inputs for {@link serializeDocument}. */
export interface SerializeDocumentParams {
  /**
   * Schemas whose reachable definitions populate `$defs`. Document serialization
   * passes owned definitions; {@link ts.standalone} passes the root schema.
   */
  entryPoints: readonly Schema[];
  /**
   * The schema rendered as the document body. Omit for a pure definition library
   * (`{ $id, $defs }` with no root constraint).
   */
  body?: Schema;
  $id: string;
  draft?: JSONSchemaDraft;
  /** The document being emitted, if any — drives the inline-vs-reference decision. */
  currentDoc?: Document;
}

/** Collects definitions, serializes for the requested draft, and checks satisfiability. */
export function serializeDocument(params: SerializeDocumentParams): {
  doc: JSONSchemaDocument;
  dependencies: Set<Document>;
} {
  const dependencies = new Set<Document>();
  const ctx: SerializationContext = {
    definitions: new Map(),
    definitionNames: new Map(),
    reservedNames: new Set(),
    genericDepth: 0,
    visiting: new Set(),
    currentDoc: params.currentDoc,
    dependencies,
  };

  for (const entryPoint of params.entryPoints) {
    if (isDefinitionSchema(entryPoint) && entryPoint.owner === params.currentDoc) {
      if (ctx.reservedNames.has(entryPoint.name)) {
        throw new DuplicateDefinitionError(entryPoint.name, params.$id);
      }
      ctx.reservedNames.add(entryPoint.name);
    }
  }

  // Collect body definitions first, followed by remaining entry points.
  if (params.body) {
    collectDefinitions(params.body as SchemaBase, ctx);
  }
  for (const entryPoint of params.entryPoints) {
    collectDefinitions(entryPoint as SchemaBase, ctx);
  }

  const body = params.body ? serializeSchema(params.body as SchemaBase, ctx) : {};

  const $defs: Record<string, JSONSchemaType> = {};
  for (const [name, defSchema] of ctx.definitions) {
    $defs[name] = serializeSchema(defSchema, ctx);
  }

  const doc: JSONSchemaDocument = {
    $id: params.$id,
    $defs,
    ...body,
  };

  if (params.draft === 'draft/2019-09') {
    assertNoDynamicKeywords(doc);
    lowerTupleKeywords(doc);
  }

  assertDocumentSatisfiable(doc);

  return { doc, dependencies };
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface ResolvedObject {
  properties: Record<string, JsonValue>;
  required: readonly string[];
  additionalProperties: boolean | JsonValue | undefined;
}

/**
 * Maps document IDs to definitions for cross-document satisfiability checks.
 */
type DefsRegistry = Map<string, Record<string, JsonValue>>;

/** Split a `$defs` `$ref` into its document base (`null` if local) and name. */
function parseDefsRef(ref: string): { base: string | null; name: string } | null {
  const marker = '#/$defs/';
  const index = ref.indexOf(marker);
  if (index === -1) {
    return null;
  }
  const base = ref.slice(0, index);
  return {
    base: base === '' ? null : base,
    name: ref
      .slice(index + marker.length)
      .replace(/~1/g, '/')
      .replace(/~0/g, '~'),
  };
}

/**
 * Checks `allOf` satisfiability and resolves cross-document references when a registry is provided.
 */
function assertDocumentSatisfiable(doc: JSONSchemaDocument, registry?: DefsRegistry): void {
  const $defs = (doc.$defs ?? {}) as unknown as Record<string, JsonValue>;
  visitSchema(doc, (schema) => {
    if (Array.isArray(schema.allOf)) {
      checkAllOfSatisfiable(schema.allOf as JsonValue[], $defs, doc.$id, registry ?? new Map());
    }
  });
}

/**
 * Checks satisfiability for documents with cross-document `$ref`s.
 */
export function assertDocumentSetSatisfiable(docs: readonly JSONSchemaDocument[]): void {
  const registry: DefsRegistry = new Map(
    docs.map((doc) => [doc.$id, (doc.$defs ?? {}) as unknown as Record<string, JsonValue>]),
  );
  for (const doc of docs) {
    assertDocumentSatisfiable(doc, registry);
  }
}

function checkAllOfSatisfiable(
  members: JsonValue[],
  $defs: Record<string, JsonValue>,
  base: string | null,
  registry: DefsRegistry,
): void {
  const resolved = members.map((m) => resolveToObject(m, $defs, base, registry, new Set()));
  const closed = resolved.filter(
    (r): r is ResolvedObject => r !== null && r.additionalProperties === false,
  );
  if (closed.length === 0) {
    return;
  }
  const requiredKeys = new Set<string>();
  for (const r of resolved) {
    if (!r) continue;
    for (const k of r.required) {
      requiredKeys.add(k);
    }
  }
  for (const c of closed) {
    const declared = new Set(Object.keys(c.properties));
    const missing = [...requiredKeys].filter((k) => !declared.has(k));
    if (missing.length === 0) continue;
    const declaredList = [...declared].sort().join(', ') || '(none)';
    throw new UnsatisfiableSchemaError(
      `Schema serialization: an allOf branch is closed (additionalProperties: false) ` +
        `but required key${missing.length > 1 ? 's' : ''} [${missing.map((k) => `"${k}"`).join(', ')}] ` +
        `come${missing.length > 1 ? '' : 's'} from a sibling branch (declared: ${declaredList}). ` +
        `This composition can't be satisfied. Open up the closed branch, drop the conflicting ` +
        `\`required\` from the sibling, or restructure so the closed shape lists every required key.`,
    );
  }
}

/**
 * Resolves a schema node to an object, following local and registered
 * cross-document `$ref`s. Returns `null` for unions, non-object schemas,
 * unresolvable references, and cycles.
 */
function resolveToObject(
  value: JsonValue,
  $defs: Record<string, JsonValue>,
  base: string | null,
  registry: DefsRegistry,
  visiting: Set<string>,
): ResolvedObject | null {
  if (!isJsonObject(value)) {
    return null;
  }
  if (typeof value.$ref === 'string') {
    const parsed = parseDefsRef(value.$ref);
    if (!parsed) {
      return null;
    }
    let targetDefs = $defs;
    let targetBase = base;
    if (parsed.base !== null) {
      const foreign = registry.get(parsed.base);
      if (foreign === undefined) {
        // Cross-document ref with no sibling document supplied — unresolvable
        // here. The per-document check intentionally leaves these as null.
        return null;
      }
      targetDefs = foreign;
      targetBase = parsed.base;
    }
    const key = `${targetBase ?? ''}#${parsed.name}`;
    if (visiting.has(key)) {
      return null;
    }
    const target = targetDefs[parsed.name];
    if (target === undefined) {
      return null;
    }
    visiting.add(key);
    try {
      return resolveToObject(target, targetDefs, targetBase, registry, visiting);
    } finally {
      visiting.delete(key);
    }
  }
  if (Array.isArray(value.oneOf) || Array.isArray(value.anyOf) || value.if !== undefined) {
    return null;
  }
  if (Array.isArray(value.allOf)) {
    // Treat nested allOf as a sub-document — its own satisfiability will be
    // checked when we recurse via walkForAllOf. For the parent allOf's
    // purposes, we can't reduce it to a single object shape cheaply.
    return null;
  }
  if (value.type !== 'object' && value.properties === undefined) {
    return null;
  }
  return {
    properties: (value.properties as Record<string, JsonValue> | undefined) ?? {},
    required: (value.required as string[] | undefined) ?? [],
    additionalProperties: value.additionalProperties as boolean | JsonValue | undefined,
  };
}
