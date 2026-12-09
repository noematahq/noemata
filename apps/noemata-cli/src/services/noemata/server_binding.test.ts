import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_BASE_PORT, WORKTREE_OFFSET_ENV } from '@noemata/workspace/worktree.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import { resolveServerBinding } from './server_binding.ts';

const logger = {
  debug: vi.fn(),
  warn: vi.fn(),
  child: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  info: vi.fn(),
  trace: vi.fn(),
  isLogLevelEnabled: vi.fn(),
} satisfies Logger;

const dirs: string[] = [];

beforeEach(() => {
  // This suite is about `NOEMATA_*` overrides, so one already exported here —
  // by the very developer working on them — would silently rewrite what it
  // asserts. `stubEnv(…, undefined)` removes it for the test and restores it after.
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('NOEMATA_API')) {
      vi.stubEnv(name, undefined);
    }
  }
  // A `NOEMATA_WORKTREE_OFFSET` in the environment would move the `'auto'` port.
  vi.stubEnv(WORKTREE_OFFSET_ENV, '0');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map((dir) => fsp.rm(dir, { recursive: true, force: true })));
});

async function tempProject(config: ProjectConfig): Promise<Project> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-binding-'));
  dirs.push(dir);
  return { name: 'test', dir, config, local: {}, worktreeName: null };
}

/** Write `config/server/server.overrides.yml`, the user-owned layer above `server.yml`. */
async function writeOverrides(project: Project, yaml: string): Promise<void> {
  const paths = getProjectPaths(project);
  await fsp.mkdir(paths.server.dir, { recursive: true });
  await fsp.writeFile(paths.server.overridesFile, yaml, 'utf-8');
}

function resolve(project: Project): ReturnType<typeof resolveServerBinding> {
  return resolveServerBinding({
    project,
    paths: getProjectPaths(project),
    dev: false,
    env: process.env,
    logger,
  });
}

describe('resolveServerBinding', () => {
  it('takes the port and hostname from noemata.json when nothing else sets them', async () => {
    const project = await tempProject({ app: { local: { port: 3400, tls: 'none' } } });

    await expect(resolve(project)).resolves.toEqual({
      port: 3400,
      hostname: 'localhost',
      scheme: 'http',
      portFromProject: true,
    });
  });

  it("resolves an 'auto' port the way the server does", async () => {
    const project = await tempProject({ app: { local: { port: 'auto' } } });

    await expect(resolve(project)).resolves.toMatchObject({ port: SERVER_BASE_PORT });
  });

  it('honours NOEMATA_API_SERVER_PORT, which the server applies over every file', async () => {
    const project = await tempProject({ app: { local: { port: 3400 } } });
    vi.stubEnv('NOEMATA_API_SERVER_PORT', '4000');

    await expect(resolve(project)).resolves.toMatchObject({ port: 4000, portFromProject: false });
  });

  it('reads NOEMATA_API_SERVER_PORT from the environment it is given', async () => {
    const project = await tempProject({ app: { local: { port: 3400 } } });

    await expect(
      resolveServerBinding({
        project,
        paths: getProjectPaths(project),
        dev: false,
        env: { NOEMATA_API_SERVER_PORT: '45678' },
        logger,
      }),
    ).resolves.toMatchObject({ port: 45678, portFromProject: false });
    await expect(resolve(project)).resolves.toMatchObject({ port: 3400, portFromProject: true });
  });

  it('honours a hostname and TLS mode supplied through the environment', async () => {
    const project = await tempProject({ app: { local: { port: 3400 } } });
    vi.stubEnv('NOEMATA_API_SERVER_HOSTNAME', '0.0.0.0');
    vi.stubEnv('NOEMATA_API_SERVER_TLS', 'external');

    await expect(resolve(project)).resolves.toMatchObject({
      hostname: '0.0.0.0',
      scheme: 'https',
      // The port is still the project's, whatever else moved around it.
      portFromProject: true,
    });
  });

  it('honours server.overrides.yml, which the wizard-generated stub advertises', async () => {
    const project = await tempProject({ app: { local: { port: 3400 } } });
    await writeOverrides(project, 'api:\n  server:\n    port: 4100\n');

    await expect(resolve(project)).resolves.toMatchObject({ port: 4100, portFromProject: false });
  });

  it('counts an override that names the port noemata.json already had as a pin', async () => {
    // A deployment that exports the port to match `noemata.json` still owns it:
    // reading the two as equal and calling the port the project's would let a
    // port shift rewrite `app.local.port` while the server stayed put.
    const project = await tempProject({ app: { local: { port: 3400 } } });
    vi.stubEnv('NOEMATA_API_SERVER_PORT', '3400');

    await expect(resolve(project)).resolves.toMatchObject({ port: 3400, portFromProject: false });
  });

  it('counts an overrides file that names the same port as a pin too', async () => {
    const project = await tempProject({ app: { local: { port: 3400 } } });
    await writeOverrides(project, 'api:\n  server:\n    port: 3400\n');

    await expect(resolve(project)).resolves.toMatchObject({ portFromProject: false });
  });

  it("leaves the port the project's when an override touches only its neighbours", async () => {
    const project = await tempProject({ app: { local: { port: 3400 } } });
    await writeOverrides(project, 'api:\n  server:\n    hostname: 0.0.0.0\n');

    await expect(resolve(project)).resolves.toMatchObject({
      hostname: '0.0.0.0',
      portFromProject: true,
    });
  });

  it('lets the environment win over server.overrides.yml, as the server does', async () => {
    const project = await tempProject({ app: { local: { port: 3400 } } });
    await writeOverrides(project, 'api:\n  server:\n    port: 4100\n');
    vi.stubEnv('NOEMATA_API_SERVER_PORT', '4200');

    await expect(resolve(project)).resolves.toMatchObject({ port: 4200 });
  });

  it('derives the scheme from the TLS the CLI materializes for the local app', async () => {
    const project = await tempProject({ app: { local: { port: 3400, tls: 'mkcert' } } });

    await expect(resolve(project)).resolves.toMatchObject({ scheme: 'https' });
  });

  it('resolves nothing for an app this project does not serve', async () => {
    const external = await tempProject({ app: { external: { hosts: 'https://noemata.example' } } });
    const none = await tempProject({});

    await expect(resolve(external)).resolves.toBeNull();
    await expect(resolve(none)).resolves.toBeNull();
  });
});
