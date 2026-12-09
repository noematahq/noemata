import { describe, expect, it } from 'vitest';
import {
  evaluatePrStateGate,
  parseMergedHeadList,
  parsePrList,
  pickNewest,
  sanitizedGitEnv,
  type BranchPrInfo,
} from './pr_state_check.mts';

const BRANCH = 'claude/feature';
const OPEN_PR: BranchPrInfo = {
  number: 42,
  state: 'OPEN',
  url: 'https://github.com/org/repo/pull/42',
};
const MERGED_PR: BranchPrInfo = {
  number: 42,
  state: 'MERGED',
  url: 'https://github.com/org/repo/pull/42',
};
const CLOSED_PR: BranchPrInfo = {
  number: 42,
  state: 'CLOSED',
  url: 'https://github.com/org/repo/pull/42',
};

describe('evaluatePrStateGate', () => {
  it('allows a detached HEAD (no branch to check)', () => {
    expect(evaluatePrStateGate({ branch: undefined, pr: MERGED_PR })).toBeUndefined();
  });

  it('allows a branch with no PR yet', () => {
    expect(evaluatePrStateGate({ branch: BRANCH, pr: undefined })).toBeUndefined();
  });

  it('allows a branch whose PR is open (including reopened ones)', () => {
    expect(evaluatePrStateGate({ branch: BRANCH, pr: OPEN_PR })).toBeUndefined();
  });

  it('blocks a merged PR and names it', () => {
    const reason = evaluatePrStateGate({ branch: BRANCH, pr: MERGED_PR });
    expect(reason).toMatch(/PR #42 for 'claude\/feature' is merged/);
    expect(reason).toContain(MERGED_PR.url);
  });

  it('blocks a closed PR and names it', () => {
    const reason = evaluatePrStateGate({ branch: BRANCH, pr: CLOSED_PR });
    expect(reason).toMatch(/PR #42 for 'claude\/feature' is closed/);
    expect(reason).toContain(CLOSED_PR.url);
  });
});

describe('pickNewest', () => {
  it('returns undefined for an empty list', () => {
    expect(pickNewest([])).toBeUndefined();
  });

  it('picks the PR with the highest number', () => {
    const older: BranchPrInfo = { number: 100, state: 'MERGED', url: 'u1' };
    const newer: BranchPrInfo = { number: 150, state: 'OPEN', url: 'u2' };
    expect(pickNewest([older, newer])).toEqual(newer);
    expect(pickNewest([newer, older])).toEqual(newer);
  });
});

describe('parsePrList', () => {
  it('parses a valid entry', () => {
    const parsed = parsePrList(
      JSON.stringify([{ number: 7, state: 'MERGED', url: 'https://example/pull/7' }]),
    );
    expect(parsed).toEqual([{ number: 7, state: 'MERGED', url: 'https://example/pull/7' }]);
  });

  it('drops malformed entries and unknown states', () => {
    const parsed = parsePrList(
      JSON.stringify([
        { number: 'nope', state: 'MERGED', url: 'x' },
        { number: 1, state: 'DRAFT', url: 'x' },
        { number: 2, state: 'OPEN', url: 'y' },
      ]),
    );
    expect(parsed).toEqual([{ number: 2, state: 'OPEN', url: 'y' }]);
  });

  it('returns an empty list on unparseable output', () => {
    expect(parsePrList('not json')).toEqual([]);
    expect(parsePrList('')).toEqual([]);
  });
});

describe('parseMergedHeadList', () => {
  it('parses head-ref entries', () => {
    const parsed = parseMergedHeadList(
      JSON.stringify([
        { headRefName: 'a', headRefOid: 'abc' },
        { headRefName: 'b', headRefOid: 'def' },
      ]),
    );
    expect(parsed).toEqual([
      { headRefName: 'a', headRefOid: 'abc' },
      { headRefName: 'b', headRefOid: 'def' },
    ]);
  });

  it('drops entries missing either field', () => {
    const parsed = parseMergedHeadList(
      JSON.stringify([
        { headRefName: 'a' },
        { headRefOid: 'x' },
        { headRefName: 'c', headRefOid: 'y' },
      ]),
    );
    expect(parsed).toEqual([{ headRefName: 'c', headRefOid: 'y' }]);
  });
});

describe('sanitizedGitEnv', () => {
  it('strips every GIT_* variable', () => {
    const clean = sanitizedGitEnv({
      GIT_DIR: '/some/gitdir',
      GIT_WORK_TREE: '/some/tree',
      GIT_COMMON_DIR: '/some/common',
      GIT_INDEX_FILE: '/some/index',
      PATH: '/usr/bin',
      HOME: '/home/user',
    });
    expect(Object.keys(clean).sort()).toEqual(['HOME', 'PATH']);
  });

  it('leaves non-GIT variables untouched', () => {
    const clean = sanitizedGitEnv({ PATH: '/usr/bin', GITHUB_TOKEN: 'x' });
    expect(clean).toEqual({ PATH: '/usr/bin', GITHUB_TOKEN: 'x' });
  });
});
