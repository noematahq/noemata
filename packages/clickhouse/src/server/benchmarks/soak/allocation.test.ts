import type { HeapProfiler } from 'node:inspector';
import { expect, test } from 'vitest';
import { summarizeAllocations } from './allocation.ts';

test('allocation totals count builtin allocations under the nearest repository owner once', () => {
  const node = (
    url: string,
    selfSize: number,
    children: HeapProfiler.SamplingHeapProfileNode[] = [],
  ): HeapProfiler.SamplingHeapProfileNode => ({
    selfSize,
    children,
    callFrame: { functionName: 'fn', url, scriptId: '1', lineNumber: 0, columnNumber: 0 },
  });
  expect(
    summarizeAllocations({
      head: node('', 1, [
        node('file:///repo/packages/a.ts', 2, [node('', 3), node('file:///repo/packages/b.ts', 4)]),
      ]),
    }),
  ).toEqual({
    allocatedBytes: 10,
    owners: { 'packages/a.ts:1 fn': 5, 'packages/b.ts:1 fn': 4, 'runtime / dependencies': 1 },
  });
});
