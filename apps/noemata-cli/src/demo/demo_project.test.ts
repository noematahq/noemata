import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { demoStateDir, writeDemoConfig } from './demo_config.ts';
import { toDemoProject } from './demo_project.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'noemata-demo-project-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function demoProject() {
  return {
    name: 'noemata-demo',
    dir,
    config: {
      deployment: { name: 'noemata_demo_0a1b2c3d' },
      db: {
        clickhouse: {
          external: { hosts: 'http://localhost:18124', native_port: 19001 },
        },
      },
    },
    local: {},
    worktreeName: null,
  };
}

it('reads the ports from the ClickHouse connection and the demo config', async () => {
  const project = demoProject();
  expect(await toDemoProject(project)).toBeNull();
  await writeDemoConfig(project, { profile: 'slim', shop_port: 18081 });
  expect(await toDemoProject(project)).toEqual({
    project,
    profile: 'slim',
    ports: { shop: 18081, clickhouse: { http: 18124, native: 19001 } },
    clusterName: 'noemata-demo-0a1b2c3d',
    kubeconfig: path.join(dir, '.data', 'demo', 'kubeconfig'),
  });
});

it('reads no ClickHouse ports for a remote ClickHouse', async () => {
  const project = {
    ...demoProject(),
    config: {
      ...demoProject().config,
      db: { clickhouse: { external: { hosts: 'https://ch.test:8443', native_port: 9440 } } },
    },
  };
  await writeDemoConfig(project, { profile: 'slim', shop_port: 18081, clickhouse: 'remote' });
  expect((await toDemoProject(project))?.ports).toEqual({ shop: 18081, clickhouse: null });
});

it('rejects a demo config that does not match its schema', async () => {
  const project = demoProject();
  await writeDemoConfig(project, { profile: 'slim', shop_port: 18081 });
  await writeFile(
    path.join(demoStateDir(project), 'config.json'),
    JSON.stringify({ profile: 'huge' }),
  );
  await expect(toDemoProject(project)).rejects.toThrow(/is not a valid demo config/);
});
