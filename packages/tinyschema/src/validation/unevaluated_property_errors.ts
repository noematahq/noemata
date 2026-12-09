import type { OutputUnit, Schema } from '@cfworker/json-schema';

type SchemaLookup = Record<string, Schema | boolean>;

const unescapePointer = (segment: string) => segment.replace(/~1/g, '/').replace(/~0/g, '~');

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Resolves cfworker's evaluation path, including its synthetic `$ref` segments. */
function schemaAt(root: Schema | boolean, path: string, lookup: SchemaLookup): unknown {
  let schema: unknown = root;
  for (const segment of path.slice(2).split('/')) {
    if (segment === '$ref' && object(schema)) {
      const ref = schema.__absolute_ref__ ?? schema.$ref;
      schema = typeof ref === 'string' ? lookup[ref] : schema[segment];
    } else if (Array.isArray(schema)) {
      schema = schema[Number(segment)];
    } else if (object(schema)) {
      schema = schema[unescapePointer(segment)];
    } else {
      return undefined;
    }
  }
  return schema;
}

/** Only unconditional declarations count; a different union or conditional arm may reject the key. */
function declaresProperty(
  schema: unknown,
  key: string,
  lookup: SchemaLookup,
  seen: Set<object>,
): boolean {
  if (!object(schema) || seen.has(schema)) {
    return false;
  }
  seen.add(schema);
  if (
    object(schema.properties) &&
    Object.hasOwn(schema.properties, key) &&
    schema.properties[key] !== false
  ) {
    return true;
  }
  const ref = schema.__absolute_ref__ ?? schema.$ref;
  if (typeof ref === 'string' && declaresProperty(lookup[ref], key, lookup, seen)) {
    return true;
  }
  return (
    Array.isArray(schema.allOf) &&
    schema.allOf.some((member) => declaresProperty(member, key, lookup, seen))
  );
}

/** Removes declared-key follow-ons when a missing field invalidates an object's annotations. */
export function pruneUnevaluatedPropertyErrors(
  errors: OutputUnit[],
  root: Schema | boolean,
  lookup: SchemaLookup,
): OutputUnit[] {
  const missingFields = errors.filter(
    (error) => error.keyword === 'required' || error.keyword === 'dependentRequired',
  );
  if (missingFields.length === 0) {
    return errors;
  }
  const excluded = new Set<number>();
  return errors.filter((error, index) => {
    if (excluded.has(index)) {
      return false;
    }
    if (error.keyword !== 'unevaluatedProperties') {
      return true;
    }
    const path = error.keywordLocation.slice(0, -'/unevaluatedProperties'.length);
    if (
      !missingFields.some(
        (missing) =>
          missing.instanceLocation === error.instanceLocation &&
          missing.keywordLocation.startsWith(`${path}/`),
      )
    ) {
      return true;
    }
    const key = /^Property "(.+)" does not match unevaluated properties schema\.$/.exec(
      error.error,
    )?.[1];
    const schema = path === '#' ? root : schemaAt(root, path, lookup);
    if (
      key === undefined ||
      !object(schema) ||
      schema.unevaluatedProperties !== false ||
      !declaresProperty(schema, key, lookup, new Set())
    ) {
      return true;
    }
    const next = errors[index + 1];
    const pointer = `${error.instanceLocation}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
    if (next?.keyword === 'false' && next.instanceLocation === pointer) {
      excluded.add(index + 1);
    }
    return false;
  });
}
