import { useMemo } from './use_memo.ts';

type BlockChildKey<P> = Extract<keyof P, `@block/${string}` | `@element/${string}`>;

/**
 * Infers the child block type from `WithBlock<T, C>` props.
 *
 * Given `WithBlock<T, C> = T & (C | { block: C })`, distributes over
 * the union to extract `C`:
 * - From `T & { block: C }` → extracts `C` via the `block` property.
 * - From `T & C` (inline) → picks the `@block/...` / `@element/...` keys.
 * - From a member with neither (a block whose child is optional) → `null`, so
 *   {@link useWithBlock} is typed nullable for that block.
 */
type ExtractBlockChild<P> = P extends { block: infer C }
  ? C
  : [BlockChildKey<P>] extends [never]
    ? null
    : Pick<P, BlockChildKey<P>>;

/**
 * Converts a block object type to a `{ type, value }` variant.
 *
 * For `{ '@block/text': BlockTextProps }` →
 *   `{ type: '@block/text'; value: BlockTextProps }`
 */
type ToBlockVariant<T> = T extends any
  ? { [K in keyof T]: { type: K; value: T[K] } }[keyof T]
  : never;

/**
 * Return type of `extractWithBlock`.
 *
 * - If `P` can be `undefined`, returns `ToBlockVariant<...> | null`.
 * - If `P` cannot be `undefined`, returns `ToBlockVariant<...>`.
 */
export type ExtractedBlockChild<P> = undefined extends P
  ? ToBlockVariant<ExtractBlockChild<Exclude<P, undefined>>> | null
  : ToBlockVariant<ExtractBlockChild<P>>;

/**
 * Return type of `useWithBlock`.
 *
 * - If `P` can be `undefined`, returns `ExtractBlockChild<...> | null`.
 * - If `P` cannot be `undefined`, returns `ExtractBlockChild<P>` (non-null).
 */
export type WithBlockResult<P> = undefined extends P
  ? ExtractBlockChild<Exclude<P, undefined>> | null
  : ExtractBlockChild<P>;

/**
 * Extracts the child block entry from `WithBlock<T, C>` props
 * as a typed `{ type, value }` pair.
 *
 * Both notations produce the same output:
 * - `{ block: { '@block/text': 'hello' } }` → `{ type: '@block/text', value: 'hello' }`
 * - `{ '@block/text': 'hello', ...ownProps }` → `{ type: '@block/text', value: 'hello' }`
 *
 * Returns `null` when no block child is found.
 *
 * Pure function — does not use hooks. Safe to call anywhere.
 */
export function extractWithBlock<P>(props: P): ExtractedBlockChild<P> {
  if (props == null) {
    return null as ExtractedBlockChild<P>;
  }

  const record = props as Record<string, unknown>;

  if ('block' in record && record['block'] != null) {
    const block = record['block'] as Record<string, unknown>;
    const type = findBlockKey(block);
    if (type) {
      return { type, value: block[type] } as ExtractedBlockChild<P>;
    }
    return null as ExtractedBlockChild<P>;
  }

  const type = findBlockKey(record);
  if (type) {
    return { type, value: record[type] } as ExtractedBlockChild<P>;
  }

  return null as ExtractedBlockChild<P>;
}

/**
 * Hook that extracts the child block from `WithBlock<T, C>` props
 * and returns it as a full block object `{ [type]: value }`.
 *
 * Memoizes the reconstructed block by `type` + `value` reference,
 * ensuring referential stability across renders.
 *
 * @see extractWithBlock for the pure `{ type, value }` version.
 */
export function useWithBlock<P extends object | undefined>(props: P): WithBlockResult<P> {
  const entry = extractWithBlock(props);

  return useMemo(() => {
    if (!entry) {
      return null as WithBlockResult<P>;
    }
    return { [entry.type]: entry.value } as WithBlockResult<P>;
  }, [entry?.type, entry?.value]);
}

/** Finds the first `@block/...` or `@element/...` key with a non-null value. */
function findBlockKey(record: Record<string, unknown>): string | undefined {
  return Object.keys(record).find((key) => isBlockChildKey(key) && record[key] != null);
}

function isBlockChildKey(key: string): boolean {
  return key.startsWith('@block/') || key.startsWith('@element/');
}

/**
 * The own props of `WithBlock<T, C>` props: every key except `block` and the
 * inline `@block/...` / `@element/...` child keys.
 *
 * Pure function — does not use hooks. Safe to call anywhere.
 */
export function omitWithBlock<P extends object>(props: P): Omit<P, 'block' | BlockChildKey<P>> {
  return Object.fromEntries(
    Object.entries(props).filter(([key]) => key !== 'block' && !isBlockChildKey(key)),
  ) as Omit<P, 'block' | BlockChildKey<P>>;
}
