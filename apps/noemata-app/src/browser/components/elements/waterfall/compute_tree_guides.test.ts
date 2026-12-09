import { describe, expect, it } from 'vitest';
import { computeTreeGuides, type TreeGuide } from './compute_tree_guides.ts';

/** Reconstruct the classic ASCII rendering from the boolean guides — keeps the
 * expectations human-readable and asserts the geometry the renderer relies on. */
function guidesToAscii(verticals: TreeGuide): string {
  if (verticals.length === 0) return '';
  let prefix = '';
  for (let j = 0; j < verticals.length - 1; j++) {
    prefix += verticals[j] ? '│   ' : '    ';
  }
  prefix += verticals[verticals.length - 1] ? '├── ' : '└── ';
  return prefix;
}

function serialize(depths: number[]): string {
  const guides = computeTreeGuides(depths.map((depth) => ({ depth })));
  return depths.map((depth, i) => `${depth}|${guidesToAscii(guides[i])}`).join('\n');
}

describe('computeTreeGuides', () => {
  it('returns an empty guide for a single root', () => {
    expect(computeTreeGuides([{ depth: 0 }])).toEqual([[]]);
  });

  it('branches direct children with ├── and the last with └──', () => {
    // root
    // ├── a
    // ├── b
    // └── c
    expect(serialize([0, 1, 1, 1])).toBe(['0|', '1|├── ', '1|├── ', '1|└── '].join('\n'));
  });

  it('continues a vertical bar through a non-last parent', () => {
    // root
    // ├── a
    // │   └── a1
    // └── b
    expect(serialize([0, 1, 2, 1])).toBe(['0|', '1|├── ', '2|│   └── ', '1|└── '].join('\n'));
  });

  it('uses blank spacing under a last parent', () => {
    // root
    // └── a
    //     └── a1
    expect(serialize([0, 1, 2])).toBe(['0|', '1|└── ', '2|    └── '].join('\n'));
  });

  it('handles deep mixed nesting', () => {
    // root
    // ├── a
    // │   ├── a1
    // │   └── a2
    // └── b
    //     └── b1
    expect(serialize([0, 1, 2, 2, 1, 2])).toBe(
      ['0|', '1|├── ', '2|│   ├── ', '2|│   └── ', '1|└── ', '2|    └── '].join('\n'),
    );
  });

  it('handles multiple roots independently', () => {
    expect(serialize([0, 1, 0, 1])).toBe(['0|', '1|└── ', '0|', '1|└── '].join('\n'));
  });

  it('exposes the raw boolean geometry', () => {
    // root / ├── a / │ └── a1 / └── b  →  per-row vertical continuations
    expect(computeTreeGuides([0, 1, 2, 1].map((depth) => ({ depth })))).toEqual([
      [],
      [true], // a: elbow continues (b follows)
      [true, false], // a1: column under a continues, own elbow is last
      [false], // b: last child
    ]);
  });
});
