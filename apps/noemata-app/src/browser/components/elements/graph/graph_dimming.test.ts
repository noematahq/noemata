import { describe, expect, it } from 'vitest';
import { dimmingCss } from './graph_dimming.ts';

describe('dimmingCss', () => {
  it('dims the vertices and edges that are not lit', () => {
    expect(dimmingCss('g1', new Set(['a', 'b']), ['e-a-b-0'])).toBe(
      '.g1 .react-flow__node.graph-vertex:not([data-id="a"], [data-id="b"]){opacity:0.35}' +
        '.g1 .react-flow__edge:not([data-id="e-a-b-0"]){opacity:0.2}',
    );
  });

  it('dims every edge when none is lit', () => {
    expect(dimmingCss('g1', new Set(['a']), [])).toBe(
      '.g1 .react-flow__node.graph-vertex:not([data-id="a"]){opacity:0.35}.g1 .react-flow__edge{opacity:0.2}',
    );
  });

  it('escapes quotes and backslashes in vertex ids', () => {
    expect(dimmingCss('g1', new Set(['a"b\\c']), [])).toContain('[data-id="a\\"b\\\\c"]');
  });
});
