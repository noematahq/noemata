import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { applyNonInteractiveConfig } from '../init/noninteractive_config.ts';
import { chooseAgentIntegrations } from './agent_integrations.ts';
import { findDemoProject } from './demo_project.ts';
import { ensureDemoProject, type EnsureDemoProjectOptions } from './project.ts';

let root: string;
let dir: string;

vi.mock('../project/resolve_project.ts', () => ({
  resolveProjectForSetup: async () => ({
    project: { name: 'noemata-demo', dir, config: {}, local: {}, worktreeName: null },
    create: async () => {
      await mkdir(dir, { recursive: true });
    },
  }),
}));
vi.mock('./agent_integrations.ts', () => ({
  detectAgentIntegrations: async () => [],
  chooseAgentIntegrations: vi.fn(async () => []),
}));
vi.mock('../init/noninteractive_config.ts', () => ({
  applyNonInteractiveConfig: vi.fn(async () => {
    throw new Error('collector download failed');
  }),
}));

beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(path.join(os.tmpdir(), 'noemata-ensure-demo-'));
  dir = path.join(root, 'demo');
  await mkdir(path.join(root, 'frames'));
  await writeFile(path.join(root, 'frames', 'otel-demo.page.json'), '{}');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function options(): EnsureDemoProjectOptions {
  return {
    dir,
    ports: { shop: 18081, clickhouse: { http: 18124, native: 19001 } },
    remote: null,
    env: null,
    deploymentName: 'noemata_demo_0a1b2c3d',
    demo: { profile: 'slim', shop_port: 18081 },
    pkg: { localOverlay: '', shopManifest: () => '', frames: path.join(root, 'frames') },
    agents: 'ask',
    tls: 'none',
    logger: SILENT_LOGGER,
    signal: new AbortController().signal,
  };
}

it('keeps the project and its frames discoverable by demo stop and rm when setup fails', async () => {
  await expect(ensureDemoProject(options())).rejects.toThrow('collector download failed');
  expect(vi.mocked(applyNonInteractiveConfig).mock.calls[0]![1]).toMatchObject({
    deferClickHouseCompatibility: true,
  });

  const demo = await findDemoProject(dir);
  expect({ profile: demo.profile, ports: demo.ports, clusterName: demo.clusterName }).toEqual({
    profile: 'slim',
    ports: { shop: 18081, clickhouse: { http: 18124, native: 19001 } },
    clusterName: 'noemata-demo-0a1b2c3d',
  });
  await access(path.join(dir, '@frames', 'otel-demo.page.json'));
});

it('does not create the project when the agent question is interrupted', async () => {
  vi.mocked(chooseAgentIntegrations).mockRejectedValueOnce(new Error('cancelled'));
  await expect(ensureDemoProject(options())).rejects.toThrow('cancelled');
  await expect(access(dir)).rejects.toThrow();
});
