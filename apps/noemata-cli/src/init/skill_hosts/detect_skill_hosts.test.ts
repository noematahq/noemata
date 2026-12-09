import { describe, expect, it } from 'vitest';
import { resolveSkillHostDestinations } from './detect_skill_hosts.ts';

describe('resolveSkillHostDestinations', () => {
  it('maps selectors to their host destinations regardless of detection', () => {
    expect(resolveSkillHostDestinations(['cursor']).map((d) => d.id)).toEqual(['cursor']);
    // `claude` selector maps to the `claude_code` host id.
    expect(resolveSkillHostDestinations(['claude']).map((d) => d.id)).toEqual(['claude_code']);
  });

  it('preserves the known-destinations order and resolves multiple selectors', () => {
    expect(resolveSkillHostDestinations(['cursor', 'agents', 'claude']).map((d) => d.id)).toEqual([
      'agents',
      'claude_code',
      'cursor',
    ]);
  });

  it('returns nothing for an empty selection', () => {
    expect(resolveSkillHostDestinations([])).toEqual([]);
  });
});
