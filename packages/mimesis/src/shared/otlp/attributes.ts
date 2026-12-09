import { uint8ArrayToBase64 } from '@noemata/std/base64.ts';

/**
 * OTLP `AnyValue` flattened into a TypeScript-friendly shape. Mirrors the
 * proto's `string | bool | int | double | array | kvlist | bytes` union
 * without requiring callers to wrap leaves.
 */
export type AttributeValue =
  | string
  | number
  | boolean
  | bigint
  | Uint8Array
  | readonly AttributeValue[]
  | { readonly [key: string]: AttributeValue };

export type Attributes = { readonly [key: string]: AttributeValue };

/**
 * Render an attribute value into the `Map(String, String)` shape used by
 * the ClickHouse exporter schema. The collector's exporter uses pdata's
 * `AsString()` which JSON-encodes complex types — we match that.
 */
export function attributeValueToString(value: AttributeValue): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Uint8Array) {
    return uint8ArrayToBase64(value);
  }
  return JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
}

export function attributesToStringMap(attributes: Attributes): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(attributes)) {
    out[key] = attributeValueToString(attributes[key]);
  }
  return out;
}
