import { describe, expect, it } from 'vitest';
import { rand } from '../rand/rand.ts';
import { generateSpanId, generateTraceId } from './ids.ts';

describe('ID generation', () => {
  it('produces 16-char hex span IDs and 32-char hex trace IDs', () => {
    const r = rand({ seed: 0 });
    expect(generateSpanId(r)).toMatch(/^[0-9a-f]{16}$/);
    expect(generateTraceId(r)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('is deterministic for a given seed', () => {
    expect(generateTraceId(rand({ seed: 42 }))).toBe(generateTraceId(rand({ seed: 42 })));
    expect(generateSpanId(rand({ seed: 42 }))).toBe(generateSpanId(rand({ seed: 42 })));
  });

  it('generates 100k span IDs in a tight budget (smoke test for hot path)', () => {
    const r = rand({ seed: 0 });
    const N = 100_000;
    const start = performance.now();
    for (let i = 0; i < N; i++) {
      generateSpanId(r);
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(100);
  });
});
