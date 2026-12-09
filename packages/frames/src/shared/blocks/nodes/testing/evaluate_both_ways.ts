import type { Subscription } from 'rxjs';
import { expect } from 'vitest';
import type { ExpressionEnvironment } from '../../runtime/expressions/expression_environment.ts';
import {
  evaluateSource,
  sourceStream,
  type SourceInput,
} from '../../runtime/expressions/expression_source.ts';
import {
  ExpressionSlot,
  type ExpressionSlotValue,
} from '../../runtime/expressions/expression_slot.ts';

/** The first value of a source, or the error it failed with first. */
export type FirstOutcome<T> = { value: T } | { error: unknown };

/**
 * Reads a source created by `create` twice, each time from a fresh source:
 * the first value or error of its stream, and the result of `evaluate()`.
 * Asserts that both outcomes are equal, comparing values passed through
 * `serialize` and errors by the names and messages of their cause chains, and
 * returns the serialized outcome. `dispose` runs after each read.
 */
export async function evaluateBothWays<T, S = T>(
  create: () => { source: SourceInput<T>; dispose: () => void },
  serialize: (value: T) => S = (value) => value as unknown as S,
): Promise<FirstOutcome<S>> {
  const streamed = create();
  const subscriptions: Subscription[] = [];
  const fromStream = await new Promise<FirstOutcome<S>>((resolve) => {
    subscriptions.push(
      sourceStream(streamed.source).subscribe({
        next: (value) => resolve({ value: serialize(value) }),
        error: (error: unknown) => resolve({ error }),
      }),
    );
  });
  streamed.dispose();
  for (const subscription of subscriptions) {
    subscription.unsubscribe();
  }
  const evaluated = create();
  let fromEvaluate: FirstOutcome<S>;
  try {
    fromEvaluate = { value: serialize(await evaluateSource(evaluated.source, null)) };
  } catch (error) {
    fromEvaluate = { error };
  }
  evaluated.dispose();
  expect(comparable(fromEvaluate)).toEqual(comparable(fromStream));
  return fromStream;
}

/** `outcome` with an error replaced by the names and messages of its cause chain. */
function comparable<S>(outcome: FirstOutcome<S>): unknown {
  if ('value' in outcome) {
    return outcome;
  }
  const chain: string[] = [];
  for (let current = outcome.error; current !== undefined;) {
    if (!(current instanceof Error)) {
      chain.push(String(current));
      break;
    }
    chain.push(`${current.name}: ${current.message}`);
    current = current.cause;
  }
  return { error: chain };
}

/** {@link evaluateBothWays} for `value` in an {@link ExpressionSlot} of `env`. */
export function evaluateSlotBothWays<T, S = T>(
  env: ExpressionEnvironment,
  value: ExpressionSlotValue<T>,
  serialize?: (value: T) => S,
): Promise<FirstOutcome<S>> {
  return evaluateBothWays(() => {
    const slot = new ExpressionSlot<T>(env);
    slot.set(value);
    return { source: slot, dispose: () => slot.dispose() };
  }, serialize);
}
