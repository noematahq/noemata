import { describe, expect, it } from 'vitest';
import { parsePushedBranches, pushVerdict } from './pushed_refs.mts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const ZERO = '0'.repeat(40);

describe('parsePushedBranches', () => {
  it('reads branch updates and leaves out tags, deletions, and other lines', () => {
    const stdin = [
      `refs/heads/feature ${A} refs/heads/feature ${ZERO}`,
      `HEAD ${B} refs/heads/renamed ${C}`,
      `refs/tags/v1 ${C} refs/tags/v1 ${ZERO}`,
      `(delete) ${ZERO} refs/heads/gone ${A}`,
      'not a hook line',
      '',
    ].join('\n');
    expect(parsePushedBranches(stdin)).toEqual([
      { branch: 'feature', sha: A },
      { branch: 'renamed', sha: B },
    ]);
  });
});

describe('pushVerdict', () => {
  const branches = [
    { branch: 'bottom', sha: A },
    { branch: 'top', sha: B },
  ];
  const verdict = (passed: string[], head: string) =>
    pushVerdict({
      branches,
      head,
      passedAs: (sha) => (passed.includes(sha) ? `${sha.slice(0, 1)}-ledger` : undefined),
    });

  it('skips when every pushed tree passed, and gates HEAD when it is the only one left', () => {
    expect({
      allPassed: verdict([A, B], C),
      headLeft: verdict([A], B),
    }).toEqual({
      allPassed: {
        passed: [
          { branch: 'bottom', sha: A, passedAs: 'a-ledger' },
          { branch: 'top', sha: B, passedAs: 'b-ledger' },
        ],
        next: { skip: {} },
      },
      headLeft: {
        passed: [{ branch: 'bottom', sha: A, passedAs: 'a-ledger' }],
        next: { gateHead: {} },
      },
    });
  });

  it('refuses commits other than HEAD that have not passed', () => {
    expect({
      otherBranch: verdict([], C).next,
      headAndOther: verdict([], B).next,
    }).toEqual({
      otherBranch: { refuse: { unverified: branches } },
      headAndOther: { refuse: { unverified: [{ branch: 'bottom', sha: A }] } },
    });
  });
});
