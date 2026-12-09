import { describe, expect, it } from 'vitest';
import { resolveAuthentication, type AuthenticationConfig } from './authentication_config.ts';

describe('resolveAuthentication', () => {
  it('returns the enabled methods, with `verify` defaulting to `every_request`', () => {
    const configs: Record<string, AuthenticationConfig> = {
      none: 'none',
      sign_in: { sign_in: { run_as: 'user' } },
      'sign_in with verify': { sign_in: { run_as: 'instance', verify: 'sign_in' } },
      basic: { basic: { run_as: 'instance' } },
      both: [{ basic: { run_as: 'user' } }, { sign_in: { run_as: 'instance' } }],
      'empty list': [],
    };
    expect(
      Object.fromEntries(
        Object.entries(configs).map(([name, config]) => [name, resolveAuthentication(config)]),
      ),
    ).toEqual({
      none: {},
      sign_in: { sign_in: { run_as: 'user', verify: 'every_request' } },
      'sign_in with verify': { sign_in: { run_as: 'instance', verify: 'sign_in' } },
      basic: { basic: { run_as: 'instance' } },
      both: {
        basic: { run_as: 'user' },
        sign_in: { run_as: 'instance', verify: 'every_request' },
      },
      'empty list': {},
    });
  });
});
