import { describe, expect, it } from 'vitest';
import { resolveInstallChecks, VALIDATE_FLAG_OPTIONS } from './install_checks.ts';

describe('resolveInstallChecks', () => {
  it('defaults to validation when the flag is not passed', () => {
    expect(resolveInstallChecks({})).toBe('validate');
    expect(VALIDATE_FLAG_OPTIONS.validate.default).toBe(true);
  });

  it('returns none for --no-validate', () => {
    expect(resolveInstallChecks({ validate: false })).toBe('none');
  });
});
