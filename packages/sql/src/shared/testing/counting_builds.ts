import { vi } from 'vitest';
import { QueryTemplate } from '../query_template.ts';
import type { SlotTypes, TemplateValue } from '../query_template_slot.ts';

/** A method whose own bound-tree builds {@link countingBuilds} leaves out of its count. */
export interface ExcludedMethod {
  readonly owner: object;
  readonly method: string;
}

/**
 * Runs `run` and returns its result and the number of bound template trees
 * it built outside the calls to the `excluded` methods. A test of a reader
 * that hands nodes to code another change converts excludes that code.
 */
export function countingBuilds<T>(
  run: () => T,
  excluded: readonly ExcludedMethod[] = [],
): { result: T; builds: number } {
  let inside = 0;
  let builds = 0;
  const restores = excluded.map(({ owner, method }) => {
    const target = owner as Record<string, (...args: unknown[]) => unknown>;
    const original = target[method]!;
    const spy = vi.spyOn(target, method).mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      inside++;
      try {
        return original.apply(this, args);
      } finally {
        inside--;
      }
    });
    return () => spy.mockRestore();
  });
  const boundBody = QueryTemplate.prototype.boundBody;
  const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody').mockImplementation(function (
    this: QueryTemplate<SlotTypes, TemplateValue>,
    ...args: Parameters<typeof boundBody>
  ) {
    if (inside === 0) {
      builds++;
    }
    return boundBody.apply(this, args);
  });
  try {
    const result = run();
    return { result, builds };
  } finally {
    bound.mockRestore();
    for (const restore of restores) {
      restore();
    }
  }
}
