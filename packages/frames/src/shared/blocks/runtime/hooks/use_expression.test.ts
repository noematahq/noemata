import { firstValueFrom } from 'rxjs';
import { expect, test } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { useExpression$ } from './use_expression.ts';

test('constant inputs preserve stream and value identity across reads and cycles', async () => {
  const { hooks } = createTestHooks();
  const input = { value: 42 };
  try {
    const first = hooks.cycle(() => useExpression$(input));
    expect(hooks.cycle(() => useExpression$(input))).toBe(first);
    expect(await firstValueFrom(first)).toBe(input);
    expect(await firstValueFrom(first)).toBe(input);
    const replacement = { value: 43 };
    const next = hooks.cycle(() => useExpression$(replacement));
    expect(next).not.toBe(first);
    expect(await firstValueFrom(next)).toBe(replacement);
    expect(await firstValueFrom(first)).toBe(input);
  } finally {
    hooks.dispose();
  }
});

test('undefined is emitted and completed on every constant read', () => {
  const { hooks } = createTestHooks();
  try {
    const stream = hooks.cycle(() => useExpression$(undefined));
    const events: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      stream.subscribe({
        next: (value) => events.push(value),
        complete: () => events.push('complete'),
      });
    }
    expect(events).toEqual([undefined, 'complete', undefined, 'complete']);
  } finally {
    hooks.dispose();
  }
});
