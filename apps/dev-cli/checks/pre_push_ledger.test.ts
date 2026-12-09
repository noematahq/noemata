import { describe, expect, it } from 'vitest';
import {
  appendToLedger,
  chooseComparison,
  ledgerCandidates,
  parseLedger,
  usableEntries,
  type Candidate,
  type LedgerEntry,
} from './pre_push_ledger.mts';

function entry(name: string, overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    commit: `commit-${name}`,
    tree: `tree-${name}`,
    base: 'origin/main',
    complete: true,
    ...overrides,
  };
}

describe('parseLedger', () => {
  it('reads entries oldest first and drops lines that are not entries', () => {
    const text = [
      JSON.stringify(entry('a')),
      'not json',
      JSON.stringify({ commit: 'c', tree: 't' }),
      '',
      JSON.stringify(entry('b', { complete: false })),
    ].join('\n');
    expect(parseLedger(text)).toEqual([entry('a'), entry('b', { complete: false })]);
  });
});

describe('appendToLedger', () => {
  it('keeps the 200 most recent entries', () => {
    const entries = Array.from({ length: 200 }, (_, index) => entry(String(index)));
    const kept = parseLedger(appendToLedger(entries, entry('new')));
    expect({
      count: kept.length,
      first: kept[0]?.commit,
      last: kept.at(-1)?.commit,
    }).toEqual({ count: 200, first: 'commit-1', last: 'commit-new' });
  });
});

describe('usableEntries', () => {
  it('returns complete entries and entries with the same base, newest first, one per tree', () => {
    const ledger = [
      entry('old', { tree: 'tree-shared' }),
      entry('stacked', { base: 'feature', complete: false }),
      entry('other-stack', { base: 'other', complete: false }),
      entry('complete-stack', { base: 'other' }),
      entry('new', { tree: 'tree-shared' }),
    ];
    expect(usableEntries(ledger, 'feature').map(({ commit }) => commit)).toEqual([
      'commit-new',
      'commit-complete-stack',
      'commit-stacked',
    ]);
  });
});

describe('ledgerCandidates', () => {
  it('offers the newest 20 entries, and none when HEAD already passed', () => {
    const usable = Array.from({ length: 25 }, (_, index) => entry(String(index)));
    expect({
      newTree: ledgerCandidates(usable, 'tree-new').map(({ commit }) => commit),
      recheck: ledgerCandidates(usable, 'tree-3'),
    }).toEqual({
      newTree: usable.slice(0, 20).map(({ commit }) => commit),
      recheck: [],
    });
  });
});

describe('chooseComparison', () => {
  const counts: Record<string, number> = {
    base: 40,
    a: 12,
    b: 3,
    c: 3,
    same: 0,
    after: 0,
    unverifiedBase: 5,
    passed: 5,
  };
  const counted: string[] = [];
  const countChangedFiles = (commit: string) => {
    counted.push(commit);
    return counts[commit];
  };
  const candidate = (commit: string, fromLedger = true, complete = true): Candidate => ({
    commit,
    complete,
    fromLedger,
  });

  it('chooses the candidate with the fewest changed files, the earlier on a tie', () => {
    expect(
      chooseComparison(
        [
          candidate('base', false),
          candidate('a'),
          candidate('b'),
          candidate('c'),
          candidate('gone'),
        ],
        countChangedFiles,
      ),
    ).toEqual({ ...candidate('b'), changedFiles: 3 });
  });

  it('prefers a complete candidate on a tie', () => {
    expect(
      chooseComparison(
        [candidate('unverifiedBase', false, false), candidate('passed')],
        countChangedFiles,
      ),
    ).toEqual({ ...candidate('passed'), changedFiles: 5 });
  });

  it('stops at a candidate without changed files', () => {
    counted.length = 0;
    expect({
      chosen: chooseComparison(
        [candidate('a'), candidate('same'), candidate('after')],
        countChangedFiles,
      ),
      counted,
    }).toEqual({ chosen: { ...candidate('same'), changedFiles: 0 }, counted: ['a', 'same'] });
  });

  it('keeps looking past an incomplete candidate without changed files', () => {
    expect(
      chooseComparison(
        [candidate('same', true, false), candidate('after'), candidate('gone')],
        countChangedFiles,
      ),
    ).toEqual({ ...candidate('after'), changedFiles: 0 });
  });

  it('returns undefined when no candidate can be compared', () => {
    expect(chooseComparison([candidate('gone')], countChangedFiles)).toBeUndefined();
  });
});
