import { describe, expect, it } from 'vitest';
import { createHeapAccounting } from './heap_accounting.ts';

describe('createHeapAccounting', () => {
  it('reports heap spaces and counts scavenges once their entries arrive', async () => {
    using heap = createHeapAccounting();
    let last: { index: number; values: number[] } | null = null;
    // Allocates more than the young generation holds, so V8 scavenges.
    for (let index = 0; index < 1_000_000; index++) {
      last = { index, values: [index] };
    }
    for (let turn = 0; turn < 3; turn++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const sample = heap.sample();

    expect({
      last: last?.index,
      spaces: ['new_space', 'old_space', 'code_space', 'large_object_space'].filter(
        (name) => (sample.spaces[name]?.committed ?? 0) > 0,
      ),
      used: sample.heapUsed > 0 && sample.heapUsed <= sample.heapTotal,
      scavenged: sample.gc.scavenges > 0,
    }).toEqual({
      last: 999_999,
      spaces: ['new_space', 'old_space', 'code_space', 'large_object_space'],
      used: true,
      scavenged: true,
    });
  });
});
