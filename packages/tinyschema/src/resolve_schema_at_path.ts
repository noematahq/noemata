import type { Schema } from './schema.ts';
import {
  isDefinitionSchema,
  isLazySchema,
  isSchemaBase,
  SchemaBase,
  unwrapSchema,
} from './schema.ts';
import { isTaggedUnionSchema } from './tagged_union.ts';

/**
 * A path into a JSON value: object keys and array indices, outermost first.
 * `['@block/waterfall', 'x1']` addresses `value['@block/waterfall'].x1`.
 */
export type SchemaPath = ReadonlyArray<string | number>;

/**
 * Nesting bound when walking combinators without a path to consume. Enumeration
 * has no segment count to terminate on, so a self-referential `oneOf` reached
 * through a lazy would otherwise recurse forever.
 */
const COMBINATOR_MAX_DEPTH = 16;

/**
 * Find the schema declared for the value at `path` within a value shaped by
 * `root`. Returns the navigated leaf **without unwrapping or union-narrowing**
 * it (only `lazy` wrappers are resolved), so a {@link
 * import('./schema.ts').Definition} or a `oneOf` is returned intact — pair this
 * with {@link definitionChainAtValue} to identify it by definition.
 *
 * `value` (the whole root value) disambiguates unions encountered *along* the
 * path: a `oneOf`/`anyOf` is narrowed to the branch consistent with the value
 * at that position, and a tagged union is descended by its discriminator key.
 * Pass it whenever the value is available.
 *
 * Returns `undefined` when the path can't be navigated (a missing property, an
 * out-of-range index, or a leaf reached before the path was consumed).
 */
export function resolveSchemaAtPath(
  root: Schema,
  path: SchemaPath,
  value?: unknown,
): Schema | undefined {
  return walk(root, path, value);
}

/**
 * The chain of named {@link import('./schema.ts').Definition}s reached at a leaf
 * schema, outermost first, narrowing `oneOf`/`anyOf` to the branch matching
 * `value`, and retaining the definitions from every `allOf` member. E.g. a `where` leaf yields `[QueryWhereExpression, QueryFragment,
 * QueryFragmentText]`. Callers identify a field's role by matching these against
 * known definition objects (by identity) and taking the first recognized one.
 */
export function definitionChainAtValue(schema: Schema, value?: unknown): Schema[] {
  return definitionChain(schema, value, 0);
}

function definitionChain(schema: Schema, value: unknown, depth: number): Schema[] {
  if (depth > COMBINATOR_MAX_DEPTH) {
    return [];
  }
  const chain: Schema[] = [];
  let cursor: Schema | undefined = schema;
  for (let i = 0; cursor !== undefined && i < 32; i++) {
    cursor = resolveLazies(cursor);
    if (isDefinitionSchema(cursor)) {
      chain.push(cursor);
      cursor = cursor.getInnerSchema();
      continue;
    }
    if (isTaggedUnionSchema(cursor) || !isSchemaBase(cursor)) {
      break;
    }
    const data = cursor.getData();
    const allOf = data.allOf as Schema[] | undefined;
    if (allOf) {
      chain.push(...allOf.flatMap((member) => definitionChain(member, value, depth + 1)));
      break;
    }
    const branches = unionBranches(data);
    if (branches) {
      cursor = branches.find((branch) => matchesShape(branch, value, depth + 1));
      continue;
    }
    const conditional = ifThenElseBranch(data, value, depth);
    if (conditional) {
      cursor = conditional;
      continue;
    }
    break;
  }
  return chain;
}

/**
 * Every property name a schema declares at its own level, unioned across
 * combinator members and tagged-union variants, with definitions and lazies
 * unwrapped.
 *
 * The enumerating counterpart to the segment-directed lookup {@link
 * resolveSchemaAtPath} performs: use this when the key is not known up front
 * and has to be matched against what the schema accepts — resolving a
 * `snake_case` config key out of an environment variable name, say, or
 * offering completions. Keys are unioned because a value satisfies only one
 * branch, but any branch's key is a name the schema can accept.
 *
 * `value` selects among `if`/`then`/`else` arms exactly as it does in {@link
 * resolveSchemaAtPath}; pass the same value to both and every key this returns
 * is one that function can resolve. Omit it from both and both consider every
 * arm.
 *
 * Returns `[]` for a leaf, and for an open map (`additionalProperties` with no
 * declared properties) — an open map names no keys of its own, so an empty
 * result there means "anything", not "nothing". Ask {@link resolveSchemaAtPath}
 * for a specific key to tell the two apart.
 */
export function propertyKeysOf(schema: Schema, value?: unknown): string[] {
  const keys = new Set<string>();
  collectPropertyKeys(schema, keys, 0, value);
  return [...keys];
}

function collectPropertyKeys(
  schema: Schema,
  keys: Set<string>,
  depth: number,
  value: unknown,
): void {
  if (depth > COMBINATOR_MAX_DEPTH) {
    return;
  }

  const concrete = unwrapSchema(resolveLazies(schema));
  if (!concrete) {
    return;
  }

  if (isTaggedUnionSchema(concrete)) {
    for (const variant of concrete.getVariants()) {
      keys.add(variant.key);
    }
    return;
  }

  const data = concrete.getData();

  const properties = data.properties as Record<string, Schema> | undefined;
  if (properties) {
    for (const key of Object.keys(properties)) {
      keys.add(key);
    }
  }

  for (const arm of conditionalArms(data, value) ?? []) {
    collectPropertyKeys(arm, keys, depth + 1, value);
  }

  for (const branch of descendBranches(data) ?? []) {
    collectPropertyKeys(branch, keys, depth + 1, value);
  }
}

function walk(schema: Schema, path: SchemaPath, value: unknown): Schema | undefined {
  if (path.length === 0) {
    return resolveLazies(schema);
  }
  const [segment, ...rest] = path;
  const child = childSchema(schema, segment!, value);
  if (child === undefined) {
    return undefined;
  }
  return walk(child, rest, readValue(value, segment!));
}

/**
 * The schema for property/index `segment` of `schema`. Unwraps definitions and
 * lazies, descends tagged unions by discriminator key and `if`/`then`/`else` by
 * the value, and falls back to `additionalProperties`.
 *
 * Union navigation tries value-consistent members first. Intersections retain
 * every member's child constraint, including constraints declared beside the
 * combinator, so named roles survive composition with a broader schema.
 */
function childSchema(
  schema: Schema,
  segment: string | number,
  value: unknown,
  depth = 0,
): Schema | undefined {
  if (depth > COMBINATOR_MAX_DEPTH) {
    return undefined;
  }
  const concrete = unwrapSchema(resolveLazies(schema));
  if (!concrete) {
    return undefined;
  }

  if (isTaggedUnionSchema(concrete)) {
    return concrete.getVariants().find((variant) => variant.key === segment)?.body;
  }

  const data = concrete.getData();

  const own = ownChildSchema(data, segment, value);
  const arms = conditionalArms(data, value);
  if (arms) {
    for (const arm of arms) {
      const resolved = childSchema(arm, segment, value, depth + 1);
      if (resolved !== undefined) {
        return intersectChildren([own, resolved]);
      }
    }
    return own;
  }

  const allOf = data.allOf as Schema[] | undefined;
  if (allOf) {
    return intersectChildren([
      own,
      ...allOf.map((member) => childSchema(member, segment, value, depth + 1)),
    ]);
  }
  const branches = unionBranches(data);
  if (branches) {
    const ordered = [...branches].sort(
      (a, b) => Number(matchesSchemaShape(b, value)) - Number(matchesSchemaShape(a, value)),
    );
    for (const branch of ordered) {
      const resolved = childSchema(branch, segment, value, depth + 1);
      if (resolved !== undefined) {
        return intersectChildren([own, resolved]);
      }
    }
  }
  return own;
}

function intersectChildren(candidates: (Schema | undefined)[]): Schema | undefined {
  const children = candidates.filter((child): child is Schema => child !== undefined);
  return children.length > 1 ? new SchemaBase({ allOf: children }) : children[0];
}

function ownChildSchema(
  data: Record<string, unknown>,
  segment: string | number,
  value: unknown,
): Schema | undefined {
  if (isIndex(segment) && (data.type === 'array' || Array.isArray(value))) {
    const index = Number(segment);
    const prefixItems = data.prefixItems as Schema[] | undefined;
    if (prefixItems && index < prefixItems.length) {
      return prefixItems[index];
    }
    return isSchemaBase(data.items) ? data.items : undefined;
  }

  const properties = data.properties as Record<string, Schema> | undefined;
  if (properties && segment in properties) {
    return properties[segment];
  }
  return isSchemaBase(data.additionalProperties) ? data.additionalProperties : undefined;
}

/** Matches value shapes and discriminators for schema navigation; it does not validate values. */
export function matchesSchemaShape(schema: Schema, value: unknown): boolean {
  return matchesShape(schema, value, 0);
}

function matchesShape(schema: Schema, value: unknown, depth: number): boolean {
  if (depth > COMBINATOR_MAX_DEPTH) {
    return false;
  }
  const concrete = unwrapSchema(schema);
  if (!concrete) {
    return false;
  }
  if (isTaggedUnionSchema(concrete)) {
    return (
      isPlainObject(value) &&
      concrete.getVariants().some((variant) => variant.key in (value as object))
    );
  }
  return valueMatchesData(concrete.getData(), value, depth);
}

function valueMatchesData(data: Record<string, unknown>, value: unknown, depth: number): boolean {
  if (depth > COMBINATOR_MAX_DEPTH) {
    return false;
  }
  if (data.not !== undefined) {
    const excluded = data.not;
    if (
      isSchemaBase(excluded)
        ? matchesShape(excluded, value, depth + 1)
        : isPlainObject(excluded) && valueMatchesData(excluded, value, depth + 1)
    ) {
      return false;
    }
  }
  if ('const' in data && data.const !== value) {
    return false;
  }
  if (Array.isArray(data.enum) && !data.enum.includes(value)) {
    return false;
  }
  const alternatives = unionBranches(data);
  if (alternatives && !alternatives.some((branch) => matchesShape(branch, value, depth + 1))) {
    return false;
  }
  const allOf = data.allOf as Schema[] | undefined;
  if (allOf && !allOf.every((member) => matchesShape(member, value, depth + 1))) {
    return false;
  }
  const conditional = ifThenElseBranch(data, value, depth);
  if (conditional) {
    return matchesShape(conditional, value, depth + 1);
  }
  const type = data.type as string | string[] | undefined;
  if (type === undefined) {
    return true;
  }
  const types = Array.isArray(type) ? type : [type];
  if (!types.some((candidate) => jsTypeMatches(candidate, value))) {
    return false;
  }
  return !isPlainObject(value) || objectConstraintsMatch(data, value);
}

/** Tests object shape constraints used to discriminate schema branches. */
function objectConstraintsMatch(
  data: Record<string, unknown>,
  value: Record<string, unknown>,
): boolean {
  const keys = Object.keys(value);
  const minProperties = data.minProperties as number | undefined;
  if (typeof minProperties === 'number' && keys.length < minProperties) {
    return false;
  }
  const required = data.required as string[] | undefined;
  if (required?.some((key) => !(key in value))) {
    return false;
  }
  const maxProperties = data.maxProperties as number | undefined;
  if (typeof maxProperties === 'number' && keys.length > maxProperties) {
    return false;
  }
  const pattern = propertyNamesPattern(data.propertyNames);
  return pattern === null || keys.every((key) => pattern.test(key));
}

/** Extract a `propertyNames` schema's `pattern` as a `RegExp`, or `null` if absent. */
function propertyNamesPattern(propertyNames: unknown): RegExp | null {
  if (propertyNames === undefined || propertyNames === null) {
    return null;
  }
  const data = isSchemaBase(propertyNames) ? propertyNames.getData() : propertyNames;
  const pattern = (data as Record<string, unknown>).pattern;
  return typeof pattern === 'string' ? new RegExp(pattern) : null;
}

/** Peel `lazy` wrappers (resolving the factory) while preserving definitions. */
function resolveLazies(schema: Schema): Schema {
  let cursor = schema;
  for (let i = 0; i < 16 && isLazySchema(cursor); i++) {
    cursor = cursor.resolve();
  }
  return cursor;
}

function jsTypeMatches(type: string, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
    case 'integer':
      return typeof value === 'number';
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainObject(value);
    default:
      return false;
  }
}

/**
 * Alternation branches (`oneOf`/`anyOf`) — mutually exclusive options to be
 * narrowed by the value. Excludes `allOf`, whose members all apply at once.
 */
function unionBranches(data: Record<string, unknown>): Schema[] | null {
  const oneOf = data.oneOf as Schema[] | undefined;
  const anyOf = data.anyOf as Schema[] | undefined;
  if (!oneOf && !anyOf) {
    return null;
  }
  return [...(oneOf ?? []), ...(anyOf ?? [])];
}

/**
 * Every member schema to try when navigating into a combinator — alternation
 * branches plus `allOf` members (a property may live in any composed member).
 */
function descendBranches(data: Record<string, unknown>): Schema[] | null {
  const allOf = data.allOf as Schema[] | undefined;
  const union = unionBranches(data);
  if (!union && !allOf) {
    return null;
  }
  return [...(union ?? []), ...(allOf ?? [])];
}

/**
 * For an `if`/`then`/`else` schema, the branch selected by whether `value`
 * matches the `if` condition. Returns `null` when the schema is not a
 * conditional (or the chosen branch is absent).
 */
/**
 * The `if`/`then`/`else` arms to consider, or `null` when the schema is not a
 * conditional (or carries no arm to descend).
 *
 * A conditional is *decided* by the value, so with one in hand exactly the
 * selected arm applies. Without a value the decision cannot be made, and both
 * arms are candidates — the caller then tries each in turn, the same rule
 * {@link descendBranches} members follow. Keeping the undecided case as "both"
 * is what lets {@link propertyKeysOf} and {@link resolveSchemaAtPath} agree: a
 * key enumerated from either arm can also be resolved.
 */
function conditionalArms(data: Record<string, unknown>, value: unknown): Schema[] | null {
  if (data.if === undefined) {
    return null;
  }
  if (value !== undefined) {
    const decided = ifThenElseBranch(data, value);
    return decided ? [decided] : null;
  }
  const arms = [data.then, data.else].filter((arm): arm is Schema => arm !== undefined);
  return arms.length > 0 ? arms : null;
}

function ifThenElseBranch(data: Record<string, unknown>, value: unknown, depth = 0): Schema | null {
  const ifSchema = data.if as Schema | undefined;
  if (!ifSchema) {
    return null;
  }
  const branch = (matchesShape(ifSchema, value, depth + 1) ? data.then : data.else) as
    Schema | undefined;
  return branch ?? null;
}

function readValue(value: unknown, segment: string | number): unknown {
  if (Array.isArray(value) && isIndex(segment)) {
    return value[Number(segment)];
  }
  if (isPlainObject(value)) {
    return (value as Record<string, unknown>)[String(segment)];
  }
  return undefined;
}

function isIndex(segment: string | number): boolean {
  return typeof segment === 'number' || /^\d+$/.test(segment);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
