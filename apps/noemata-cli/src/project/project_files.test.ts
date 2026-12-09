import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import {
  getProject,
  getProjectsConfig,
  NOEMATA_PROJECT_CONFIG,
  NOEMATA_PROJECT_LOCAL_CONFIG,
  NOEMATA_PROJECTS_CONFIG,
  PROJECT_CONFIG_SCHEMA_REF,
  PROJECT_LOCAL_CONFIG_SCHEMA_REF,
  unlinkProjectFromRegistry,
  updateProject,
  updateProjectLocal,
  writeProjectsConfig,
} from './project_files.ts';
import { getProjectPaths } from './project_paths.ts';
import { schemaRef } from './schema/write_schemas.ts';

describe('getProject', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noemata-project-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns null when no noemata.json is found in the ancestry', async () => {
    expect(await getProject(tmpDir)).toBeNull();
  });

  it('refuses a config that still nests integrations under collect', async () => {
    const projectDir = path.join(tmpDir, 'old-project');
    await fs.mkdir(projectDir);
    await fs.writeFile(
      path.join(projectDir, NOEMATA_PROJECT_CONFIG),
      JSON.stringify({ collect: { integrations: { external_edits: false } } }),
      'utf-8',
    );

    await expect(getProject(projectDir)).rejects.toThrow(
      '"collect.integrations" is no longer read; move it to the top-level "integrations" key',
    );
  });

  it('validates project settings with the shared schema before returning a project', async () => {
    const file = path.join(tmpDir, NOEMATA_PROJECT_CONFIG);
    await fs.writeFile(file, '{"deployment":{"name":42}}');
    await expect(getProject(tmpDir)).rejects.toMatchObject({
      name: 'InvalidProjectConfigError',
      file,
      message: expect.stringContaining('/deployment/name'),
    });
  });

  it('returns an absolute project directory and basename-derived name', async () => {
    const projectDir = path.join(tmpDir, 'my-project');
    await fs.mkdir(projectDir);
    await fs.writeFile(path.join(projectDir, NOEMATA_PROJECT_CONFIG), '{}', 'utf-8');

    const project = await getProject(projectDir);
    expect(project).toEqual({
      name: 'my-project',
      dir: projectDir,
      config: {},
      local: {},
      worktreeName: null,
    });
  });

  it('records the linked worktree that contains the project', async () => {
    const repository = path.join(tmpDir, 'repository');
    const linked = path.join(tmpDir, 'feature-one');
    git(tmpDir, 'init', '--quiet', repository);
    git(repository, 'commit', '--quiet', '--allow-empty', '--message', 'Initial');
    git(repository, 'worktree', 'add', '--quiet', '--detach', linked);
    const projectDir = path.join(linked, 'project');
    await fs.mkdir(projectDir);
    await fs.writeFile(path.join(projectDir, NOEMATA_PROJECT_CONFIG), '{}', 'utf-8');

    expect((await getProject(projectDir))?.worktreeName).toBe('feature-one');
  });

  it('strips the managed $schema reference from the in-memory config', async () => {
    const projectDir = path.join(tmpDir, 'my-project');
    await fs.mkdir(projectDir);
    await fs.writeFile(
      path.join(projectDir, NOEMATA_PROJECT_CONFIG),
      JSON.stringify({
        $schema: './.data/schemas/project.json',
        db: { clickhouse: { binary: {} } },
      }),
      'utf-8',
    );

    const project = await getProject(projectDir);
    expect(project?.config).toEqual({ db: { clickhouse: { binary: {} } } });
  });

  it('reads noemata.local.json beside noemata.json and keeps it apart from the config', async () => {
    await fs.writeFile(
      path.join(tmpDir, NOEMATA_PROJECT_CONFIG),
      JSON.stringify({ agents: { claude_code: { cwd: '..' } } }),
    );
    await fs.writeFile(
      path.join(tmpDir, NOEMATA_PROJECT_LOCAL_CONFIG),
      JSON.stringify({ $schema: PROJECT_LOCAL_CONFIG_SCHEMA_REF, agents: { codex: {} } }),
    );

    expect(await getProject(tmpDir)).toMatchObject({
      config: { agents: { claude_code: { cwd: '..' } } },
      local: { agents: { codex: {} } },
    });
  });

  it('rejects a local file with settings other than agents, naming the file', async () => {
    const file = path.join(tmpDir, NOEMATA_PROJECT_LOCAL_CONFIG);
    await fs.writeFile(path.join(tmpDir, NOEMATA_PROJECT_CONFIG), '{}');
    await fs.writeFile(file, '{"workflows":{"enabled":true}}');

    await expect(getProject(tmpDir)).rejects.toMatchObject({
      name: 'InvalidProjectLocalConfigError',
      file,
    });
  });

  it('rejects local agents that are invalid over the agents of noemata.json', async () => {
    const file = path.join(tmpDir, NOEMATA_PROJECT_LOCAL_CONFIG);
    await fs.writeFile(
      path.join(tmpDir, NOEMATA_PROJECT_CONFIG),
      JSON.stringify({ agents: { codex: { sandbox_mode: 'read-only' } } }),
    );
    await fs.writeFile(file, JSON.stringify({ agents: { codex: { permission_profile: 'ci' } } }));

    await expect(getProject(tmpDir)).rejects.toMatchObject({
      name: 'InvalidProjectLocalConfigError',
      file,
    });
  });
});

describe('updateProjectLocal', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noemata-project-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('writes noemata.local.json with its $schema and leaves noemata.json alone', async () => {
    await fs.writeFile(path.join(tmpDir, NOEMATA_PROJECT_CONFIG), '{}');
    const local = { agents: { claude_code: { executable_path: '/opt/claude' } } };
    await updateProjectLocal({ name: 'p', dir: tmpDir, config: {}, local, worktreeName: null });

    expect(
      JSON.parse(await fs.readFile(path.join(tmpDir, NOEMATA_PROJECT_LOCAL_CONFIG), 'utf-8')),
    ).toEqual({ $schema: PROJECT_LOCAL_CONFIG_SCHEMA_REF, ...local });
    expect(await fs.readFile(path.join(tmpDir, NOEMATA_PROJECT_CONFIG), 'utf-8')).toBe('{}');
    expect((await getProject(tmpDir))?.local).toEqual(local);
  });

  it('keeps PROJECT_LOCAL_CONFIG_SCHEMA_REF in sync with the real schema path', () => {
    const paths = getProjectPaths({
      name: 'p',
      dir: tmpDir,
      config: {},
      local: {},
      worktreeName: null,
    });
    expect(PROJECT_LOCAL_CONFIG_SCHEMA_REF).toBe(
      schemaRef(paths.root, paths.schemas.projectLocalSchema),
    );
  });
});

describe('updateProject', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noemata-project-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('stamps $schema as the first key and round-trips through getProject', async () => {
    const project = {
      name: 'p',
      dir: tmpDir,
      config: { db: { clickhouse: { binary: {} } } },
      local: {},
      worktreeName: null,
    };
    await updateProject(project);

    const raw = await fs.readFile(path.join(tmpDir, NOEMATA_PROJECT_CONFIG), 'utf-8');
    expect(Object.keys(JSON.parse(raw))[0]).toBe('$schema');
    expect(JSON.parse(raw).$schema).toBe('./.data/schemas/project.json');

    // getProject strips $schema, so the config round-trips to the original.
    const reloaded = await getProject(tmpDir);
    expect(reloaded?.config).toEqual(project.config);
  });

  it('replaces any stale $schema rather than duplicating it', async () => {
    const project = {
      name: 'p',
      dir: tmpDir,
      config: { $schema: 'stale', db: { clickhouse: { binary: {} } } },
      local: {},
      worktreeName: null,
    };
    await updateProject(project);

    const parsed = JSON.parse(
      await fs.readFile(path.join(tmpDir, NOEMATA_PROJECT_CONFIG), 'utf-8'),
    );
    expect(parsed.$schema).toBe('./.data/schemas/project.json');
  });

  it('keeps PROJECT_CONFIG_SCHEMA_REF in sync with the real schema path', () => {
    const paths = getProjectPaths({
      name: 'p',
      dir: tmpDir,
      config: {},
      local: {},
      worktreeName: null,
    });
    expect(PROJECT_CONFIG_SCHEMA_REF).toBe(schemaRef(paths.root, paths.schemas.projectSchema));
  });
});

describe('projects manifest', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'noemata-manifest-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('stores project dirs relative to the manifest and reads them back as absolute', async () => {
    const manifestFile = path.join(tmpDir, NOEMATA_PROJECTS_CONFIG);
    const projectA = path.join(tmpDir, 'projects', 'a');
    const projectB = path.join(tmpDir, 'apps', 'b');

    await writeProjectsConfig(manifestFile, [{ dir: projectA }, { dir: projectB }]);

    const onDisk = JSON.parse(await fs.readFile(manifestFile, 'utf-8')) as {
      projects: Array<{ dir: string }>;
    };
    expect(onDisk.projects.map((p) => p.dir)).toEqual(['./projects/a', './apps/b']);

    const resolved = await getProjectsConfig(tmpDir);
    expect(resolved?.projects.map((p) => p.dir)).toEqual([projectA, projectB]);
    expect(resolved?.manifestFile).toBe(manifestFile);
    expect(resolved?.manifestDir).toBe(tmpDir);
  });

  it('preserves upward (../) references when the project lives outside the manifest tree', async () => {
    const manifestDir = path.join(tmpDir, 'manifest');
    await fs.mkdir(manifestDir);
    const manifestFile = path.join(manifestDir, NOEMATA_PROJECTS_CONFIG);

    const outsideProject = path.join(tmpDir, 'sibling-project');
    await writeProjectsConfig(manifestFile, [{ dir: outsideProject }]);

    const onDisk = JSON.parse(await fs.readFile(manifestFile, 'utf-8')) as {
      projects: Array<{ dir: string }>;
    };
    expect(onDisk.projects[0].dir).toBe('../sibling-project');

    const resolved = await getProjectsConfig(manifestDir);
    expect(resolved?.projects[0].dir).toBe(outsideProject);
  });

  it('unlinkProjectFromRegistry removes the matching entry and rewrites the manifest', async () => {
    const manifestFile = path.join(tmpDir, NOEMATA_PROJECTS_CONFIG);
    const keep = path.join(tmpDir, 'keep');
    const remove = path.join(tmpDir, 'remove');
    await writeProjectsConfig(manifestFile, [{ dir: keep }, { dir: remove }]);

    const updated = await unlinkProjectFromRegistry(tmpDir, remove);
    expect(updated).toBe(manifestFile);

    const resolved = await getProjectsConfig(tmpDir);
    expect(resolved?.projects.map((p) => p.dir)).toEqual([keep]);
  });

  it('unlinkProjectFromRegistry returns null when the entry is not present', async () => {
    const manifestFile = path.join(tmpDir, NOEMATA_PROJECTS_CONFIG);
    const keep = path.join(tmpDir, 'keep');
    await writeProjectsConfig(manifestFile, [{ dir: keep }]);

    const updated = await unlinkProjectFromRegistry(tmpDir, path.join(tmpDir, 'never-added'));
    expect(updated).toBeNull();
  });
});
