import { describe, expect, it } from 'vitest';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { resolveEnabledAgent } from './resolve_enabled_agent.ts';

function configWith({
  agents,
  fs,
  hostname = '127.0.0.1',
  tls,
}: {
  agents: SingleTenantAppConfig['agents'];
  fs: SingleTenantAppConfig['fs'];
  hostname?: string;
  tls?: SingleTenantAppConfig['api']['server']['tls'];
}): SingleTenantAppConfig {
  return {
    agents,
    fs,
    multi_tenancy: { enabled: false },
    api: { server: { hostname, tls } },
  } as SingleTenantAppConfig;
}

const CLAUDE_CODE = { default_effort: 'high' as const };

describe('resolveEnabledAgent', () => {
  it('resolves a configured Pi provider with its working directory', () => {
    const pi = { cwd: '/pi-workspace' };
    const config = configWith({ agents: { pi }, fs: { local: {} } });
    expect(resolveEnabledAgent(config, '/workspace', 'pi')).toEqual({
      provider: 'pi',
      config: pi,
      projectDir: '/workspace',
      cwd: '/pi-workspace',
    });
  });
  it('runs in the project directory of a disk-backed workspace', () => {
    const config = configWith({
      agents: { claude_code: CLAUDE_CODE },
      fs: { local: {} },
    });
    expect(resolveEnabledAgent(config, '/workspace')).toEqual({
      provider: 'claude_code',
      projectDir: '/workspace',
      config: CLAUDE_CODE,
      cwd: '/workspace',
    });
  });

  it('prefers a configured agent cwd over the project directory', () => {
    const config = configWith({
      agents: { claude_code: { ...CLAUDE_CODE, cwd: '/agent' } },
      fs: { local: {} },
    });
    expect(resolveEnabledAgent(config, '/workspace')?.cwd).toBe('/agent');
  });

  it('returns null when claude_code is unset — the routes must 501, not fall back', () => {
    const config = configWith({ agents: {}, fs: { local: {} } });
    expect(resolveEnabledAgent(config, '/workspace')).toBeNull();
  });

  it('runs in the project directory of an fs.remote draft on disk', () => {
    const config = configWith({
      agents: { claude_code: CLAUDE_CODE },
      fs: { remote: { disk: true } },
    });
    expect(resolveEnabledAgent(config, '/workspace')?.cwd).toBe('/workspace');
  });

  it('returns null for the file-store-only remote backend', () => {
    const config = configWith({ agents: { claude_code: CLAUDE_CODE }, fs: { remote: {} } });
    expect(resolveEnabledAgent(config, '/workspace')).toBeNull();
  });

  it.each([
    { hostname: '0.0.0.0', tls: undefined },
    { hostname: 'noemata.example.com', tls: undefined },
    { hostname: '127.0.0.1', tls: 'external' as const },
  ])('returns null for a server other machines can reach ($hostname, tls $tls)', (server) => {
    const config = configWith({
      agents: { claude_code: CLAUDE_CODE },
      fs: { local: {} },
      ...server,
    });
    expect(resolveEnabledAgent(config, '/workspace')).toBeNull();
  });
});
