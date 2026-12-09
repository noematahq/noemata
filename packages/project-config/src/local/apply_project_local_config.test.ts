import { describe, expect, it } from 'vitest';
import type { ProjectConfig } from '../project_config.ts';
import { InvalidProjectLocalConfigError } from '../project_config_errors.ts';
import { applyProjectLocalConfig, resolveProjectAgents } from './apply_project_local_config.ts';

const SOURCE = '/project/noemata.local.json';

describe('resolveProjectAgents', () => {
  it('resolves the agents of every combination of the two files', () => {
    const shared = { claude_code: { cwd: '../..', default_effort: 'high' }, codex: {} } as const;
    expect({
      neither: resolveProjectAgents(undefined, undefined, SOURCE),
      sharedOnly: resolveProjectAgents(shared, undefined, SOURCE),
      sharedDecline: resolveProjectAgents(false, undefined, SOURCE),
      localOnly: resolveProjectAgents(undefined, { codex: {} }, SOURCE),
      localOverDecline: resolveProjectAgents(false, { codex: {} }, SOURCE),
      localDecline: resolveProjectAgents(shared, false, SOURCE),
      localSelectsAndOverrides: resolveProjectAgents(
        shared,
        { claude_code: { default_effort: 'low', executable_path: '/opt/claude' } },
        SOURCE,
      ),
      localEnablesNone: resolveProjectAgents(shared, {}, SOURCE),
    }).toEqual({
      neither: undefined,
      sharedOnly: shared,
      sharedDecline: false,
      localOnly: { codex: {} },
      localOverDecline: { codex: {} },
      localDecline: false,
      localSelectsAndOverrides: {
        claude_code: { cwd: '../..', default_effort: 'low', executable_path: '/opt/claude' },
      },
      localEnablesNone: {},
    });
  });

  it('rejects settings that are invalid once combined, naming the local file', () => {
    let error: unknown;
    try {
      resolveProjectAgents(
        { codex: { sandbox_mode: 'read-only' } },
        { codex: { permission_profile: 'ci' } },
        SOURCE,
      );
    } catch (thrown) {
      error = thrown;
    }
    expect(InvalidProjectLocalConfigError.is(error)).toBe(true);
    expect(error).toMatchObject({
      file: SOURCE,
      message: expect.stringContaining(
        'The agents settings are invalid when combined with the agents of noemata.json.',
      ),
    });
  });
});

describe('applyProjectLocalConfig', () => {
  it('returns the config itself when the local config sets no agents', () => {
    const config: ProjectConfig = { fs: { local: {} }, agents: { claude_code: {} } };
    expect(applyProjectLocalConfig(config, {}, SOURCE)).toBe(config);
  });

  it('replaces only agents and leaves the authored config unchanged', () => {
    const config: ProjectConfig = { fs: { local: {} }, agents: { claude_code: { cwd: 'a' } } };
    expect(applyProjectLocalConfig(config, { agents: { codex: {} } }, SOURCE)).toEqual({
      fs: { local: {} },
      agents: { codex: {} },
    });
    expect(config.agents).toEqual({ claude_code: { cwd: 'a' } });
  });
});
