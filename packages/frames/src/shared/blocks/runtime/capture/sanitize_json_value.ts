import isPlainObject from 'lodash-es/isPlainObject.js';

export interface SanitizedJSONValue {
  /** The JSON-safe value, or `undefined` when the root itself cannot be carried. */
  value: unknown;
  /** Paths (`$`, `$.rows[0].ts`) of leaves converted to a JSON stand-in. */
  converted: string[];
  /** Paths of leaves with no JSON stand-in, dropped entirely. */
  dropped: string[];
}

const DROP = Symbol('drop');

/**
 * Coerce an arbitrary captured runtime value into authorable JSON, leaf by
 * leaf: `Date`s become ISO strings and bigints become numbers (or decimal
 * strings beyond safe-integer range) — recorded in `converted` — while values
 * with no JSON stand-in (functions, class instances, non-finite numbers) are
 * dropped per field — recorded in `dropped` — rather than discarding the
 * whole value. A dropped array element becomes `null` (mirroring
 * `JSON.stringify`) so sibling indices keep their meaning.
 */
export function sanitizeJSONValue(value: unknown): SanitizedJSONValue {
  const converted: string[] = [];
  const dropped: string[] = [];

  const visit = (node: unknown, path: string): unknown => {
    if (node === null || typeof node === 'string' || typeof node === 'boolean') {
      return node;
    }
    if (typeof node === 'number') {
      if (Number.isFinite(node)) {
        return node;
      }
      dropped.push(path);
      return DROP;
    }
    if (typeof node === 'bigint') {
      converted.push(path);
      return node >= BigInt(Number.MIN_SAFE_INTEGER) && node <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(node)
        : node.toString();
    }
    if (node instanceof Date) {
      if (Number.isNaN(node.getTime())) {
        dropped.push(path);
        return DROP;
      }
      converted.push(path);
      return node.toISOString();
    }
    if (Array.isArray(node)) {
      return node.map((item, index) => {
        const child = visit(item, `${path}[${index}]`);
        return child === DROP ? null : child;
      });
    }
    if (isPlainObject(node)) {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(node as Record<string, unknown>)) {
        const child = visit(entry, `${path}.${key}`);
        if (child !== DROP) {
          result[key] = child;
        }
      }
      return result;
    }
    dropped.push(path);
    return DROP;
  };

  const result = visit(value, '$');
  return { value: result === DROP ? undefined : result, converted, dropped };
}
