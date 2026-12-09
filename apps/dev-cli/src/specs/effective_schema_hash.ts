import { hash } from '@noemata/std/server/hash.ts';
import { stringify } from '@noemata/std/stringify.ts';

/** Keywords that describe a schema without changing which documents it accepts. */
const ANNOTATIONS = new Set([
  'description',
  'title',
  'examples',
  'deprecated',
  'markdownDescription',
  '$comment',
]);

/** Keywords whose object values map names to schemas or lists. */
const MAPS = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
  'dependentRequired',
]);

/** Keywords whose value is a list in which the position of a member has a meaning. */
const ORDERED_LISTS = new Set(['prefixItems', 'items']);

/** Data keywords kept as written. A changed `default` changes a document's meaning. */
const DATA = new Set(['const', 'default']);

export type JSONValue =
  null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };

const isObject = (value: JSONValue): value is { [key: string]: JSONValue } =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const sorted = (values: JSONValue[]): JSONValue[] =>
  values
    .map((value) => ({ value, key: stringify(value) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ value }) => value);

/**
 * Removes annotations and sorts unordered lists in `schema`. Preserves tuple
 * item order and map keys.
 */
export function normalizeSchema(schema: JSONValue): JSONValue {
  if (Array.isArray(schema)) {
    return sorted(schema.map(normalizeSchema));
  }
  if (!isObject(schema)) {
    return schema;
  }
  const normalized: { [key: string]: JSONValue } = {};
  for (const [keyword, value] of Object.entries(schema)) {
    if (ANNOTATIONS.has(keyword)) {
      continue;
    }
    if (DATA.has(keyword)) {
      normalized[keyword] = value;
    } else if (ORDERED_LISTS.has(keyword) && Array.isArray(value)) {
      normalized[keyword] = value.map(normalizeSchema);
    } else if (MAPS.has(keyword) && isObject(value)) {
      normalized[keyword] = Object.fromEntries(
        Object.entries(value).map(([name, member]) => [name, normalizeSchema(member)]),
      );
    } else {
      normalized[keyword] = normalizeSchema(value);
    }
  }
  return normalized;
}

/**
 * Hashes the generated schemas after removing annotations and normalizing
 * order-insensitive lists. Defaults stay in the hash because they affect
 * document meaning.
 */
export function effectiveSchemaHash(
  documents: readonly { fileName: string; schema: unknown }[],
): string {
  return hash(
    Object.fromEntries(
      documents.map(({ fileName, schema }) => [fileName, normalizeSchema(schema as JSONValue)]),
    ),
    { encoding: 'hex' },
  );
}
