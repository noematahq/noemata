import { BlockSuspendSignal } from '../engine_errors.ts';
import type { AsyncValue, AsyncValues } from '../async_value.ts';

/**
 * Unwraps `AsyncValue<T>` values:
 *
 * - **resolved** → returns `T` (single) or `[...T]` (array)
 * - **rejected** → throws the first error
 * - **pending** → throws `BlockSuspendSignal`
 *
 * ### Array usage
 *
 * When called with an array of values, **all** values are evaluated
 * before deciding to suspend. This avoids a waterfall where the
 * first pending value prevents subsequent hooks from subscribing:
 *
 * ```ts
 * // ❌ Waterfall — size/color never subscribe if text is pending
 * const text = useAsyncValue(useExpressionValue<string>(textProp));
 * const size = useAsyncValue(useExpressionValue<Size>(sizeProp));
 *
 * // ✅ Batch — all three expressions subscribe, then suspend once
 * const [text, size, color] = useAsyncValue([
 *   useExpressionValue<string>(textProp),
 *   useExpressionValue<Size>(sizeProp),
 *   useExpressionValue<TextColor>(colorProp),
 * ]);
 * ```
 *
 * Priority: errors > pending > resolved. If any value is rejected,
 * the first error is thrown. If any value is pending, a
 * `BlockSuspendSignal` is thrown.
 */
export function useAsyncValue<T>(av: AsyncValue<T>): T;
export function useAsyncValue<T extends unknown[]>(avs: AsyncValues<T>): T;
export function useAsyncValue(input: AsyncValue<unknown> | AsyncValue<unknown>[]): unknown {
  // The single-value form is the common one and needs none of the collecting
  // below — same priority (rejected > pending > resolved), no arrays.
  if (!Array.isArray(input)) {
    if (input.state === 'rejected') {
      throw input.error;
    }
    if (input.state === 'pending') {
      throw new BlockSuspendSignal();
    }
    return input.value;
  }

  const avs = input;

  let hasPending = false;
  const errors: unknown[] = [];
  const results: unknown[] = [];

  for (const av of avs) {
    if (av.state === 'resolved') {
      results.push(av.value);
    } else if (av.state === 'rejected') {
      errors.push(av.error);
    } else {
      hasPending = true;
    }
  }

  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} async values rejected`);
  }
  if (hasPending) {
    throw new BlockSuspendSignal();
  }

  return results;
}
