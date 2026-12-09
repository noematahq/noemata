import { unwrapSchema, type Schema, type SchemaData } from './schema.ts';
import { isTaggedUnionSchema } from './tagged_union.ts';

/** The seven JSON Schema primitive types an instance can have. */
export type JSONType = 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'object' | 'array';

const ALL_JSON_TYPES: readonly JSONType[] = [
  'string',
  'number',
  'integer',
  'boolean',
  'null',
  'object',
  'array',
];

/**
 * The set of JSON types a value satisfying `schema` may have — or `'any'` when
 * the schema places no decidable constraint on the instance type.
 *
 * This is a deliberately shallow, *sound-in-one-direction* analysis: it never
 * claims a type is impossible unless the schema says so directly. Anything it
 * cannot decide (a bare `{}`, an `allOf`, a one-armed `if`/`then`, a graph that
 * recurses past the depth bound) widens to `'any'`. Callers use it to
 * *narrow* a union of candidates, so an over-broad answer only costs precision,
 * never correctness.
 *
 * Recognised shapes: `type` (single or array), `oneOf`/`anyOf` (union of the
 * branches), `if`/`then`/`else` (union of both arms), and a tagged union
 * (always `object`). Every `ts` builder that produces a typed schema sets
 * `type`, so nothing else needs recognising — a shape that reaches here
 * without one genuinely is undecidable.
 */
export function jsonTypesOf(schema: Schema): ReadonlySet<JSONType> | 'any' {
  return collect(schema, 0);
}

/**
 * Whether a value of some type in `candidate` could also satisfy `target` —
 * i.e. the two type sets intersect. `'any'` on either side always overlaps.
 *
 * `integer` and `number` are treated as overlapping: an integer instance
 * satisfies a `number` schema, and a `number` schema admits integers.
 */
export function jsonTypesOverlap(
  candidate: ReadonlySet<JSONType> | 'any',
  target: ReadonlySet<JSONType> | 'any',
): boolean {
  if (candidate === 'any' || target === 'any') {
    return true;
  }
  for (const type of candidate) {
    if (target.has(type)) {
      return true;
    }
    if (type === 'integer' && target.has('number')) {
      return true;
    }
    if (type === 'number' && target.has('integer')) {
      return true;
    }
  }
  return false;
}

/**
 * Depth bound for the recursive walk. Schemas are routinely self-recursive
 * (`Block` → `Block`), and this analysis only ever inspects the outermost few
 * layers, so bailing out to `'any'` past a shallow depth is both safe and
 * sufficient.
 */
const MAX_DEPTH = 8;

function collect(schema: Schema, depth: number): ReadonlySet<JSONType> | 'any' {
  if (depth > MAX_DEPTH) {
    return 'any';
  }
  if (isTaggedUnionSchema(schema)) {
    return new Set<JSONType>(['object']);
  }
  // `resolveLazy` is on: this runs at schema-build time for already-constructed
  // graphs, where a lazy's body is ready. A lazy that is *currently resolving*
  // (a value schema that reaches its own slot) throws inside `unwrapSchema`
  // rather than widening — the caller is a build-time factory, so surfacing the
  // init-order cycle beats silently over-admitting every expression.
  const concrete = unwrapSchema(schema);
  if (!concrete) {
    return 'any';
  }
  if (isTaggedUnionSchema(concrete)) {
    return new Set<JSONType>(['object']);
  }
  return fromData(concrete.getData(), depth);
}

function fromData(data: SchemaData, depth: number): ReadonlySet<JSONType> | 'any' {
  const declared = declaredTypes(data.type);
  if (declared) {
    return declared;
  }

  const branches = unionBranches(data);
  if (branches) {
    return unionOfBranches(branches, depth);
  }

  return 'any';
}

/** `oneOf` / `anyOf` branches, or both arms of an `if`/`then`/`else`. */
function unionBranches(data: SchemaData): Schema[] | undefined {
  if (Array.isArray(data.oneOf)) {
    return data.oneOf as Schema[];
  }
  if (Array.isArray(data.anyOf)) {
    return data.anyOf as Schema[];
  }
  // Both arms, or nothing: with no `else`, an instance that fails `if` is
  // unconstrained, so the honest answer is `'any'` — narrowing to the `then`
  // arm alone would be the one *unsound* direction this module must never take.
  if ('then' in data && 'else' in data) {
    return [data.then, data.else] as Schema[];
  }
  return undefined;
}

function unionOfBranches(branches: Schema[], depth: number): ReadonlySet<JSONType> | 'any' {
  const union = new Set<JSONType>();
  for (const branch of branches) {
    const types = collect(branch, depth + 1);
    if (types === 'any') {
      return 'any';
    }
    for (const type of types) {
      union.add(type);
    }
  }
  return union.size > 0 ? union : 'any';
}

function declaredTypes(type: unknown): ReadonlySet<JSONType> | undefined {
  if (typeof type === 'string' && isJSONType(type)) {
    return new Set([type]);
  }
  if (Array.isArray(type)) {
    const types = type.filter(isJSONType);
    return types.length > 0 ? new Set(types) : undefined;
  }
  return undefined;
}

function isJSONType(value: unknown): value is JSONType {
  return typeof value === 'string' && (ALL_JSON_TYPES as readonly string[]).includes(value);
}
