import { expect, it } from 'vitest';
import type { AuthenticationConfig } from '@noemata/app-config/config/api/authentication_config.ts';
import { defaultAppSingleTenantConfig } from '@noemata/app-config/defaults.ts';
import type { ServerConfig } from '@noemata/app-config/config/api/server_config.ts';
import { openServerWarning, plainHTTPLoginWarning } from './open_server_warning.ts';

it('warns only without a login on an address that other machines can reach', () => {
  const warns = (authentication: AuthenticationConfig, hostname: string) =>
    openServerWarning({
      api: {
        ...defaultAppSingleTenantConfig.api,
        authentication,
        server: { ...defaultAppSingleTenantConfig.api.server, hostname },
      },
    }) !== null;
  expect({
    'none on localhost': warns('none', 'localhost'),
    'none on 127.0.0.1': warns('none', '127.0.0.1'),
    'none on ::1': warns('none', '::1'),
    'none on 0.0.0.0': warns('none', '0.0.0.0'),
    'none on a name': warns('none', 'noemata.internal'),
    'sign_in on 0.0.0.0': warns({ sign_in: { run_as: 'instance' } }, '0.0.0.0'),
    'basic on 0.0.0.0': warns([{ basic: { run_as: 'user' } }], '0.0.0.0'),
  }).toEqual({
    'none on localhost': false,
    'none on 127.0.0.1': false,
    'none on ::1': false,
    'none on 0.0.0.0': true,
    'none on a name': true,
    'sign_in on 0.0.0.0': false,
    'basic on 0.0.0.0': false,
  });
});

it('warns about a login over plain HTTP on an address that other machines can reach', () => {
  const signIn: AuthenticationConfig = { sign_in: { run_as: 'instance' } };
  const warns = (
    authentication: AuthenticationConfig,
    hostname: string,
    tls: ServerConfig['tls'],
  ) =>
    plainHTTPLoginWarning({
      api: {
        ...defaultAppSingleTenantConfig.api,
        authentication,
        server: { ...defaultAppSingleTenantConfig.api.server, hostname, tls },
      },
    }) !== null;
  expect({
    'sign_in on 0.0.0.0 without TLS': warns(signIn, '0.0.0.0', undefined),
    'sign_in on 0.0.0.0 with tls none': warns(signIn, '0.0.0.0', 'none'),
    'basic on a name without TLS': warns(
      [{ basic: { run_as: 'user' } }],
      'noemata.internal',
      undefined,
    ),
    'sign_in on 0.0.0.0 behind a TLS proxy': warns(signIn, '0.0.0.0', 'external'),
    'sign_in on 0.0.0.0 with a certificate': warns(signIn, '0.0.0.0', {
      file: { cert_path: 'cert.pem', key_path: 'key.pem' },
    }),
    'sign_in on localhost without TLS': warns(signIn, 'localhost', undefined),
    'none on 0.0.0.0 without TLS': warns('none', '0.0.0.0', undefined),
  }).toEqual({
    'sign_in on 0.0.0.0 without TLS': true,
    'sign_in on 0.0.0.0 with tls none': true,
    'basic on a name without TLS': true,
    'sign_in on 0.0.0.0 behind a TLS proxy': false,
    'sign_in on 0.0.0.0 with a certificate': false,
    'sign_in on localhost without TLS': false,
    'none on 0.0.0.0 without TLS': false,
  });
});
