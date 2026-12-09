import { describe, expect, it } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { scopeProjectConfig, worktreeScopedConfig } from './worktree_scope.ts';

describe('scopeProjectConfig', () => {
  it('uses the worktree name when the config omits a deployment name', () => {
    expect(scopeProjectConfig({ fs: { remote: { disk: true } } }, 'noemata_wt_task')).toEqual({
      fs: { remote: { disk: true } },
      deployment: { name: 'noemata_wt_task' },
    });
    expect(scopeProjectConfig({ fs: { local: {} } }, 'noemata_wt_task')).toEqual({
      fs: { local: {} },
      deployment: { name: 'noemata_wt_task' },
    });
  });

  it('keeps an explicit deployment name', () => {
    const config: ProjectConfig = { fs: { remote: {} }, deployment: { name: 'team' } };
    expect(scopeProjectConfig(config, 'noemata_wt_task')).toBe(config);
  });

  it('returns the config as it is outside a worktree', () => {
    const config: ProjectConfig = { fs: { remote: {} } };
    expect(scopeProjectConfig(config, null)).toBe(config);
  });
});

describe('worktreeScopedConfig', () => {
  it('applies the agents of noemata.local.json to the config a checkout runs', () => {
    const config: ProjectConfig = {
      fs: { local: {} },
      agents: { claude_code: { cwd: '../..' }, codex: {} },
    };
    const project = {
      name: 'p',
      dir: '/p',
      config,
      local: { agents: { claude_code: { default_effort: 'low' as const } } },
      worktreeName: null,
    };
    expect(worktreeScopedConfig(project)).toEqual({
      fs: { local: {} },
      agents: { claude_code: { cwd: '../..', default_effort: 'low' } },
    });
    expect(worktreeScopedConfig({ ...project, local: {} })).toBe(config);
  });
});

it('preserves the explicit worktree deployment variant', () => {
  const config: ProjectConfig = { deployment: { worktree: {} } };
  expect(scopeProjectConfig(config, 'legacy_scope')).toBe(config);
});
