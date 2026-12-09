import { describe, expect, it } from 'vitest';
import { overflowEdgesOf } from './overflow_edges.ts';

describe('overflowEdgesOf', () => {
  it('reports the edges that hide content', () => {
    expect({
      fits: overflowEdgesOf({ scrollLeft: 0, clientWidth: 300, scrollWidth: 300 }),
      atStart: overflowEdgesOf({ scrollLeft: 0, clientWidth: 300, scrollWidth: 500 }),
      between: overflowEdgesOf({ scrollLeft: 100, clientWidth: 300, scrollWidth: 500 }),
      atEnd: overflowEdgesOf({ scrollLeft: 199.5, clientWidth: 300, scrollWidth: 500 }),
    }).toEqual({
      fits: { start: false, end: false },
      atStart: { start: false, end: true },
      between: { start: true, end: true },
      atEnd: { start: true, end: false },
    });
  });
});
