import { vi } from 'vitest';
import type { QueryDialect } from '../query_dialect.ts';

/** Runs `run` and returns its result and the number of `target.render` calls it made. */
export function countingRenders<T>(
  target: QueryDialect,
  run: () => T,
): { result: T; renders: number } {
  const render = vi.spyOn(target, 'render');
  try {
    const result = run();
    return { result, renders: render.mock.calls.length };
  } finally {
    render.mockRestore();
  }
}
