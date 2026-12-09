import { describe, expect, it } from 'vitest';
import { evaluateQualityGate, isAgentEnvironment, mergeStamps } from './quality_gates_check.mts';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

describe('isAgentEnvironment', () => {
  it('recognizes Claude Code and the project Codex environment', () => {
    expect(isAgentEnvironment({ CLAUDECODE: '1' })).toBe(true);
    expect(isAgentEnvironment({ NOEMATA_AGENT: 'codex' })).toBe(true);
  });

  it('leaves human and CI environments ungated', () => {
    expect(isAgentEnvironment({})).toBe(false);
  });
});

describe('evaluateQualityGate', () => {
  it('allows when enforcement is off (human/CI push)', () => {
    expect(
      evaluateQualityGate({
        enforced: false,
        gated: undefined,
        head: HEAD,
        commitsSinceGate: undefined,
      }),
    ).toBeUndefined();
    expect(
      evaluateQualityGate({ enforced: false, gated: OTHER, head: HEAD, commitsSinceGate: 2 }),
    ).toBeUndefined();
  });

  it('allows when HEAD cannot be resolved', () => {
    expect(
      evaluateQualityGate({
        enforced: true,
        gated: HEAD,
        head: undefined,
        commitsSinceGate: undefined,
      }),
    ).toBeUndefined();
  });

  it('blocks when the gate has never run', () => {
    expect(
      evaluateQualityGate({
        enforced: true,
        gated: undefined,
        head: HEAD,
        commitsSinceGate: undefined,
      }),
    ).toMatch(/has not been run.*pnpm gates:mark/s);
  });

  it('asks for a re-stamp when gate-driven commits landed on top of the gated commit', () => {
    expect(
      evaluateQualityGate({ enforced: true, gated: OTHER, head: HEAD, commitsSinceGate: 1 }),
    ).toMatch(/1 commit has landed since.*pnpm gates:mark/s);
    expect(
      evaluateQualityGate({ enforced: true, gated: OTHER, head: HEAD, commitsSinceGate: 3 }),
    ).toMatch(/3 commits have landed since/);
  });

  it('asks for a full re-run when the gated commit is not an ancestor of HEAD', () => {
    expect(
      evaluateQualityGate({
        enforced: true,
        gated: OTHER,
        head: HEAD,
        commitsSinceGate: undefined,
      }),
    ).toMatch(/not an ancestor of /);
  });

  it('allows when the gated commit matches HEAD', () => {
    expect(
      evaluateQualityGate({ enforced: true, gated: HEAD, head: HEAD, commitsSinceGate: 0 }),
    ).toBeUndefined();
  });
});

describe('mergeStamps', () => {
  it('appends new stamps once and keeps the newest 50', () => {
    const old = Array.from({ length: 50 }, (_, index) => `old${index}`);
    expect({
      repeat: mergeStamps(['a', 'b'], ['a']),
      capacity: mergeStamps(old, ['new'])
        .slice(0, 1)
        .concat(mergeStamps(old, ['new']).slice(-1)),
      length: mergeStamps(old, ['new']).length,
    }).toEqual({ repeat: ['b', 'a'], capacity: ['old1', 'new'], length: 50 });
  });
});
