import { describe, expect, it } from 'vitest';
import {
  resolveExternalEdits,
  resolveInstallOptions,
  resolveSkillsSelection,
} from './install_options.ts';

describe('resolveInstallOptions', () => {
  it('leaves skills / external-edits unset (defer to config)', () => {
    expect(resolveInstallOptions({})).toEqual({
      skills: undefined,
      externalEdits: undefined,
    });
  });

  it('passes through the CLI booleans untouched so the merge can see "was it set"', () => {
    expect(
      resolveInstallOptions({
        skills: false,
        'external-edits': true,
      }),
    ).toEqual({
      skills: false,
      externalEdits: true,
    });
  });
});

describe('resolveSkillsSelection', () => {
  it('lets the CLI flag win over the config value', () => {
    expect(resolveSkillsSelection(true, 'cursor')).toBe(true);
    expect(resolveSkillsSelection(false, ['claude', 'cursor'])).toBe(false);
  });

  it('falls back to the config value when the CLI flag is unset', () => {
    expect(resolveSkillsSelection(undefined, 'cursor')).toBe('cursor');
    expect(resolveSkillsSelection(undefined, ['agents', 'claude'])).toEqual(['agents', 'claude']);
    expect(resolveSkillsSelection(undefined, false)).toBe(false);
  });

  it('defaults to all hosts when neither is set', () => {
    expect(resolveSkillsSelection(undefined, undefined)).toBe(true);
  });
});

describe('resolveExternalEdits', () => {
  it('lets the CLI flag win over the config value', () => {
    expect(resolveExternalEdits(false, true)).toBe(false);
    expect(resolveExternalEdits(true, false)).toBe(true);
  });

  it('falls back to the config value, then to true', () => {
    expect(resolveExternalEdits(undefined, false)).toBe(false);
    expect(resolveExternalEdits(undefined, undefined)).toBe(true);
  });
});
