import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as clack from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { TrackedPaths } from '@noemata/cwd/host/tracked_paths';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { materializeRevision } from './materialize_revision.ts';
import { withProjectDeployment } from './with_project_deployment.ts';

vi.mock('@clack/prompts', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('./with_project_deployment.ts', () => ({ withProjectDeployment: vi.fn() }));

let root: string;
let project: Project;
let lifetime: AbortController;
let history: DeploymentHistory;

beforeEach(async () => {
  vi.clearAllMocks();
  lifetime = new AbortController();
  root = await mkdtemp(join(tmpdir(), 'noemata-attach-'));
  project = {
    name: 'instance',
    dir: join(root, 'instance'),
    config: {
      fs: { remote: { disk: true } },
      db: { clickhouse: { external: { hosts: 'http://localhost:8123' } } },
    },
    local: {},
    worktreeName: null,
  };
  await mkdir(join(project.dir, '@frames'), { recursive: true });
  const coordinator = new LocalCoordinator({ directory: join(root, 'coordination') });
  const areaLayers = createAreaLayers({
    coordinator,
    areas: DEFAULT_FILE_STORE_AREAS,
    files: new HostWorkingDirectory({ cwd: join(root, 'deployment') }),
  });
  history = new DeploymentHistory({
    reads: 'serving',
    deployment: 'noemata',
    layers: areaLayers,
    trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
    signal: lifetime.signal,
  });
  // The disk-backed fixture stands in for the remote deployment connection.
  vi.mocked(withProjectDeployment).mockImplementation(async (_options, fn) =>
    fn({
      history,
      areaLayers,
      areas: DEFAULT_FILE_STORE_AREAS,
      coordinator,
      ensureCoordination: async () => {},
      fileStore: null,
      username: 'jane',
    }),
  );
  await history.publish(
    new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content: [withHash({ path: '@frames/a.frame.json', contents: { string: '{"remote":1}' } })],
      author: { name: 'Jane' },
      message: 'Initial revision',
      noemataVersion: '1.2.3',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    }),
    lifetime.signal,
  );
});

afterEach(async () => {
  lifetime.abort();
  await rm(root, { recursive: true, force: true });
});

const attach = () =>
  materializeRevision({ project, logger: SILENT_LOGGER, signal: lifetime.signal });

describe('instance attachment', () => {
  it('writes a remote revision to a fresh disk draft and records its base without publishing', async () => {
    const head = await history.headID(lifetime.signal);
    await attach();
    expect(await readFile(join(project.dir, '@frames/a.frame.json'), 'utf8')).toBe('{"remote":1}');
    expect(Object.fromEntries((await new TrackedPaths(project.dir).read()).paths)).toEqual({
      '@frames/a.frame.json': withHash({ path: '', contents: { string: '{"remote":1}' } }).hash,
    });
    await attach();
    expect(await history.headID(lifetime.signal)).toBe(head);
    expect(await history.storedRevisions(lifetime.signal)).toHaveLength(1);
  });

  it('attaches to a later revision without advancing the deployment', async () => {
    const revision = await history.publish(
      new DeploymentPlan({
        base: await history.snapshot(lifetime.signal),
        content: [withHash({ path: '@frames/a.frame.json', contents: { string: '{"remote":2}' } })],
        author: { name: 'Jane' },
        message: 'Next revision',
        noemataVersion: '1.2.3',
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      lifetime.signal,
    );
    await attach();
    expect(await readFile(join(project.dir, '@frames/a.frame.json'), 'utf8')).toBe('{"remote":2}');
    expect(await history.headID(lifetime.signal)).toBe(revision.id);
    expect(await history.storedRevisions(lifetime.signal)).toHaveLength(2);
  });

  it('preserves conflicting local files', async () => {
    await writeFile(join(project.dir, '@frames/a.frame.json'), '{"local":1}');
    await attach();
    expect(await readFile(join(project.dir, '@frames/a.frame.json'), 'utf8')).toBe('{"local":1}');
    expect(clack.log.warn).toHaveBeenCalledWith(expect.stringContaining('local conflict'));
  });

  it('leaves a local deployment alone', async () => {
    project.config.fs = { local: {} };
    await attach();
    expect(withProjectDeployment).not.toHaveBeenCalled();
  });
});

describe('a checkout of a remote deployment without a disk draft', () => {
  beforeEach(() => {
    project.config.fs = { remote: {} };
  });

  const tracked = async () => {
    const { paths, revision } = await new TrackedPaths(project.dir).read();
    return { paths: Object.fromEntries(paths), revision };
  };

  it('records the bases of the files it holds at the served version and writes no file', async () => {
    await mkdir(join(project.dir, '@frames/b'), { recursive: true });
    await writeFile(join(project.dir, '@frames/a.frame.json'), '{"remote":1}');
    await writeFile(join(project.dir, '@frames/b/b.frame.json'), '{"local":1}');
    await history.publish(
      new DeploymentPlan({
        base: await history.snapshot(lifetime.signal),
        content: [
          withHash({ path: '@frames/a.frame.json', contents: { string: '{"remote":1}' } }),
          withHash({ path: '@frames/b/b.frame.json', contents: { string: '{"remote":1}' } }),
          withHash({ path: '@frames/c.frame.json', contents: { string: '{"remote":1}' } }),
        ],
        author: { name: 'Jane' },
        message: 'Next revision',
        noemataVersion: '1.2.3',
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      lifetime.signal,
    );
    await attach();
    expect(await tracked()).toEqual({
      paths: {
        '@frames/a.frame.json': withHash({ path: '', contents: { string: '{"remote":1}' } }).hash,
      },
      revision: null,
    });
    expect(await readFile(join(project.dir, '@frames/b/b.frame.json'), 'utf8')).toBe('{"local":1}');
    await expect(readFile(join(project.dir, '@frames/c.frame.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('leaves a checkout with a tracked revision to `noemata fetch`', async () => {
    await writeFile(join(project.dir, '@frames/a.frame.json'), '{"remote":1}');
    const revision = (await history.headID(lifetime.signal))!;
    await new TrackedPaths(project.dir).update((state) => {
      state.revision = revision;
    });
    await attach();
    expect(await tracked()).toEqual({ paths: {}, revision });
  });
});
