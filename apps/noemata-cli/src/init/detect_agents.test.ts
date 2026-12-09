import { describe, expect, it } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ProjectLocalConfig } from '@noemata/project-config/local/project_local_config.ts';
import { detectLocalAgents, projectAgents } from './detect_agents.ts';

const detected = async (binary: string) =>
  binary === 'claude' ? '/usr/local/bin/claude' : undefined;
const absent = async () => undefined;

function project(config: ProjectConfig, local: ProjectLocalConfig) {
  return { dir: '/p', config, local };
}

describe('detectLocalAgents', () => {
  it('enables a detected provider in the local config when neither file sets agents', async () => {
    expect(await detectLocalAgents(project({}, {}), detected)).toEqual({
      agents: { claude_code: {} },
    });
    expect(
      await detectLocalAgents(project({}, {}), async (binary) =>
        binary === 'pi' ? '/bin/pi' : undefined,
      ),
    ).toEqual({ agents: { pi: {} } });
  });

  it('returns the local config itself when no provider is installed', async () => {
    const local: ProjectLocalConfig = {};
    expect(await detectLocalAgents(project({}, local), absent)).toBe(local);
  });

  it('keeps agents that either file already sets, including a recorded decline', async () => {
    const local: ProjectLocalConfig = {};
    const shared: ProjectConfig = { agents: { codex: { default_model: 'example' } } };
    expect(await detectLocalAgents(project(shared, local), detected)).toBe(local);
    expect(await detectLocalAgents(project({ agents: false }, local), detected)).toBe(local);
    const declined: ProjectLocalConfig = { agents: false };
    expect(await detectLocalAgents(project({}, declined), detected)).toBe(declined);
  });
});

describe('projectAgents', () => {
  it('applies the local agents over the agents of noemata.json', () => {
    expect(
      projectAgents(
        project(
          { agents: { claude_code: { cwd: '../..' }, codex: {} } },
          { agents: { claude_code: { default_effort: 'low' } } },
        ),
      ),
    ).toEqual({ claude_code: { cwd: '../..', default_effort: 'low' } });
    expect(projectAgents(project({}, {}))).toBeUndefined();
  });
});
