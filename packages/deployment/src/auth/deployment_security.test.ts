import { describe, expect, it } from 'vitest';
import type { AuthenticationConfig } from '@noemata/app-config/config/api/authentication_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { defaultAppSingleTenantConfig } from '@noemata/app-config/defaults.ts';
import { resolveDeploymentSecurity } from './deployment_security.ts';
import { InvalidSecurityConfigError } from './security_config_errors.ts';
import { TEST_INSTANCE_IDENTITY } from './testing/test_instance_identity.ts';

function configWith(authentication: AuthenticationConfig): SingleTenantAppConfig {
  return {
    ...defaultAppSingleTenantConfig,
    api: { ...defaultAppSingleTenantConfig.api, authentication },
    db: {
      clickhouse: { hosts: 'http://127.0.0.1:9', instance_identity: TEST_INSTANCE_IDENTITY },
    },
  };
}

/** The resolved authentication, or the message of the refusal. */
function check(config: SingleTenantAppConfig): unknown {
  try {
    return resolveDeploymentSecurity(config).authentication;
  } catch (error) {
    if (!InvalidSecurityConfigError.is(error)) {
      throw error;
    }
    return error.message;
  }
}

/** A config whose `api.authentication` a file supplied; the loader does not validate it. */
function loaded(authentication: unknown): SingleTenantAppConfig {
  const config = JSON.parse(JSON.stringify(configWith('none')));
  config.api.authentication = authentication;
  return config;
}

describe('resolveDeploymentSecurity', () => {
  it('resolves each method with its `run_as`, and `verify` to `every_request` by default', () => {
    expect({
      none: check(configWith('none')),
      sign_in: check(configWith({ sign_in: { run_as: 'user' } })),
      'sign_in at sign-in': check(
        configWith({ sign_in: { run_as: 'instance', verify: 'sign_in' } }),
      ),
      basic: check(configWith({ basic: { run_as: 'instance' } })),
      both: check(configWith([{ sign_in: { run_as: 'instance' } }, { basic: { run_as: 'user' } }])),
    }).toEqual({
      none: {},
      sign_in: { sign_in: { run_as: 'user', verify: 'every_request' } },
      'sign_in at sign-in': { sign_in: { run_as: 'instance', verify: 'sign_in' } },
      basic: { basic: { run_as: 'instance' } },
      both: {
        sign_in: { run_as: 'instance', verify: 'every_request' },
        basic: { run_as: 'user' },
      },
    });
  });

  it('refuses a method without `run_as`, a method name as a string, and an unknown `verify`', () => {
    expect({
      'no run_as': check(loaded({ sign_in: {} })),
      'unknown run_as': check(loaded({ basic: { run_as: 'service_account' } })),
      'string method': check(loaded('sign_in')),
      'former name': check(loaded({ signin: { run_as: 'user' } })),
      'none with run_as': check(loaded({ none: { run_as: 'user' } })),
      'string in a list': check(loaded([{ basic: { run_as: 'user' } }, 'sign_in'])),
      'unknown verify': check(loaded({ sign_in: { run_as: 'user', verify: 'never' } })),
    }).toEqual({
      'no run_as': expect.stringContaining('`api.authentication.sign_in.run_as` is required'),
      'unknown run_as': expect.stringContaining('`api.authentication.basic.run_as` is required'),
      'string method': expect.stringContaining('unsupported value "sign_in"'),
      'former name': expect.stringContaining('unsupported value {"signin":{"run_as":"user"}}'),
      'none with run_as': expect.stringContaining('unsupported value {"none":{"run_as":"user"}}'),
      'string in a list': expect.stringContaining('unsupported value "sign_in"'),
      'unknown verify': expect.stringContaining('`api.authentication.sign_in.verify` is'),
    });
  });

  it('refuses a config that a file loaded without an instance identity', () => {
    const config = loaded('none');
    delete (config.db.clickhouse as { instance_identity?: unknown }).instance_identity;
    expect(check(config)).toContain('has no `db.clickhouse.instance_identity`');
  });
});
