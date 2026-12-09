export type Primitive = number | string | boolean;

export type NullablePrimitive = number | string | boolean | undefined | null;

export function isPrimitive(value: unknown): value is Primitive {
  return (
    value !== undefined &&
    (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean')
  );
}

export function isNullablePrimitive(value: unknown): value is NullablePrimitive {
  return value === null || isPrimitive(value);
}
