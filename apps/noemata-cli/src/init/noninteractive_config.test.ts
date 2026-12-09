import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { buildNonInteractiveConfig } from './noninteractive_config.ts';

describe('buildNonInteractiveConfig', () => {
  it('preserves an explicit scheduler decline and retention settings', () => {
    const workflows = { enabled: false, run_retention_days: 14 };
    expect(buildNonInteractiveConfig({ workflows }).workflows).toEqual(workflows);
  });

  it('defaults scheduling off and selects local workflows for a disk draft', () => {
    expect({
      undecided: buildNonInteractiveConfig({
        fs: { remote: { disk: true } },
        workflows: { max_concurrent_runs: 2 },
      }).workflows,
      enabled: buildNonInteractiveConfig({
        fs: { remote: { disk: true } },
        workflows: { enabled: true },
      }).workflows,
    }).toEqual({
      undecided: { enabled: false, max_concurrent_runs: 2, selection: 'local' },
      enabled: { enabled: true, selection: 'local' },
    });
  });

  it('fills every section with conservative defaults (self-signed HTTPS)', () => {
    expect(buildNonInteractiveConfig({})).toEqual({
      db: { clickhouse: { binary: {} } },
      fs: { local: {} },
      workflows: { enabled: true },
      collect: { collector: { binary: {} } },
      integrations: {},
      app: { local: { port: 'auto', tls: 'self-signed' } },
    });
  });

  it('enables the resolved integrations on a fresh project', () => {
    const integrations = { installed: { claude_code: {}, noemata: {} } };
    const result = buildNonInteractiveConfig({}, { integrations });
    expect(result.collect).toEqual({ collector: { binary: {} } });
    expect(result.integrations).toEqual(integrations);
  });

  it('keeps existing integrations, ignoring the resolved ones', () => {
    const existing: ProjectConfig = {
      collect: { collector: { binary: {} } },
      integrations: { installed: { noemata: {} } },
    };
    const result = buildNonInteractiveConfig(existing, {
      integrations: { installed: { claude_code: {} } },
    });
    expect(result.collect).toEqual(existing.collect);
    expect(result.integrations).toEqual(existing.integrations);
  });

  it('never clobbers a section the user already set', () => {
    const existing: ProjectConfig = {
      db: { clickhouse: { external: { hosts: 'http://ch:8123' } } },
      app: { local: { port: 4000, tls: 'mkcert' } },
    };

    const result = buildNonInteractiveConfig(existing);

    expect(result.db).toEqual(existing.db);
    // Without an explicit --tls, an already-configured app is left untouched.
    expect(result.app).toEqual(existing.app);
    expect(result.fs).toEqual({ local: {} });
    expect(result.collect).toEqual({ collector: { binary: {} } });
    expect(result.integrations).toEqual({});
  });

  describe('--tls override', () => {
    it('applies the requested backend to an unset app, preserving auto port', () => {
      const result = buildNonInteractiveConfig({}, { tls: 'mkcert' });
      expect(result.app).toEqual({ local: { port: 'auto', tls: 'mkcert' } });
    });

    it('overrides a recorded TLS choice (self-signed → mkcert upgrade), keeping the port', () => {
      const existing: ProjectConfig = { app: { local: { port: 4000, tls: 'self-signed' } } };
      const result = buildNonInteractiveConfig(existing, { tls: 'mkcert' });
      expect(result.app).toEqual({ local: { port: 4000, tls: 'mkcert' } });
    });

    it('can downgrade to plain HTTP', () => {
      const existing: ProjectConfig = { app: { local: { port: 'auto', tls: 'mkcert' } } };
      const result = buildNonInteractiveConfig(existing, { tls: 'none' });
      expect(result.app).toEqual({ local: { port: 'auto', tls: 'none' } });
    });

    it('leaves an external app untouched — its TLS is not ours to set', () => {
      const existing: ProjectConfig = { app: { external: { hosts: 'https://noemata.example' } } };
      const result = buildNonInteractiveConfig(existing, { tls: 'mkcert' });
      expect(result.app).toEqual(existing.app);
    });
  });
});

describe('the development projects', () => {
  // `pnpm dev-local` and `pnpm dev-ws` run `noemata init --yes` in a new
  // worktree, which must not edit their committed config.
  it.each(['dev-local', 'dev-ws'])('leave no section for `init --yes` to fill in %s', (name) => {
    const config = JSON.parse(
      fs.readFileSync(
        new URL(`../../../../projects/${name}/noemata.json`, import.meta.url),
        'utf-8',
      ),
    ) as ProjectConfig;
    expect(buildNonInteractiveConfig(config)).toEqual(config);
  });
});
