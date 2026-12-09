import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { NOEMATA_PROJECT_CONFIG, NOEMATA_PROJECTS_CONFIG } from './project_files.ts';
import { resolveProject, resolveProjectForSetup } from './resolve_project.ts';

describe('resolveProjectForSetup (init mode)', () => {
  let workRoot: string;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'resolve-project-init-'));
  });

  afterEach(async () => {
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('describes a fresh, empty project at the target directory', async () => {
    const dir = path.join(workRoot, 'acme');

    const { project } = await resolveProjectForSetup({
      cwd: workRoot,
      interactive: false,
      projectDir: dir,
      init: true,
    });

    expect(project.dir).toBe(path.resolve(dir));
    expect(project.name).toBe('acme');
    expect(project.config).toEqual({});
  });

  /**
   * The whole point of the two-phase resolve: setup asks a dozen cancellable
   * questions after this, and abandoning them must leave the disk as it was.
   */
  it('writes nothing until create is called', async () => {
    const dir = path.join(workRoot, 'acme');

    const { create } = await resolveProjectForSetup({
      cwd: workRoot,
      interactive: false,
      projectDir: dir,
      init: true,
    });

    expect(existsSync(dir)).toBe(false);

    await create?.();

    expect(existsSync(path.join(dir, NOEMATA_PROJECT_CONFIG))).toBe(true);
  });

  it('adopts the project that already exists at the target', async () => {
    const dir = path.join(workRoot, 'acme');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, NOEMATA_PROJECT_CONFIG), '{}');

    const { project, create } = await resolveProjectForSetup({
      cwd: workRoot,
      interactive: false,
      projectDir: dir,
      init: true,
    });

    expect(create).toBeNull();
    expect(project.dir).toBe(dir);
  });

  it('proposes a nested project instead of adopting an ancestor one', async () => {
    await fsp.writeFile(path.join(workRoot, NOEMATA_PROJECT_CONFIG), '{}');
    const dir = path.join(workRoot, 'nested');

    const { project, create } = await resolveProjectForSetup({
      cwd: workRoot,
      interactive: false,
      projectDir: dir,
      init: true,
    });

    expect(create).not.toBeNull();
    expect(project.dir).toBe(dir);
  });

  it('defaults the target directory to cwd when no projectDir is given', async () => {
    const { project, create } = await resolveProjectForSetup({
      cwd: workRoot,
      interactive: false,
      init: true,
    });
    await create?.();

    expect(project.dir).toBe(path.resolve(workRoot));
    expect(existsSync(path.join(workRoot, NOEMATA_PROJECT_CONFIG))).toBe(true);
  });
});

describe('resolveProjectForSetup (adopt mode)', () => {
  let workRoot: string;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'resolve-project-adopt-'));
  });

  afterEach(async () => {
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('fails cleanly (graceful exit, no stacktrace) when no project is found non-interactively', async () => {
    await expect(
      resolveProjectForSetup({
        cwd: workRoot,
        interactive: false,
        projectDir: workRoot,
      }),
    ).rejects.toBeInstanceOf(GracefulExitError);
  });

  it('adopts an existing project with nothing left to create', async () => {
    await fsp.writeFile(path.join(workRoot, NOEMATA_PROJECT_CONFIG), '{}');

    const { project, create } = await resolveProjectForSetup({
      cwd: workRoot,
      interactive: false,
      projectDir: workRoot,
    });

    expect(project.dir).toBe(path.resolve(workRoot));
    expect(create).toBeNull();
  });

  it('proposes one at the target under --yes, writing on create', async () => {
    const { project, create } = await resolveProjectForSetup({
      cwd: workRoot,
      interactive: false,
      projectDir: workRoot,
      yes: true,
    });

    expect(project.dir).toBe(path.resolve(workRoot));
    expect(existsSync(path.join(workRoot, NOEMATA_PROJECT_CONFIG))).toBe(false);

    await create?.();

    expect(existsSync(path.join(workRoot, NOEMATA_PROJECT_CONFIG))).toBe(true);
  });

  /**
   * The manifest is the other half of "this directory is now a project" — an
   * entry pointing at an abandoned setup is what makes the next `up` adopt it
   * without asking, so it has to wait for the same commit.
   */
  it('defers the manifest entry to create as well', async () => {
    const repoRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'resolve-project-manifest-'));
    const manifest = path.join(repoRoot, NOEMATA_PROJECTS_CONFIG);
    await fsp.writeFile(manifest, JSON.stringify({ projects: [] }));
    const dir = path.join(repoRoot, 'sub');

    try {
      const { create } = await resolveProjectForSetup({
        cwd: repoRoot,
        interactive: false,
        projectDir: dir,
        init: true,
      });

      expect(await fsp.readFile(manifest, 'utf-8')).not.toContain('sub');

      await create?.();

      expect(await fsp.readFile(manifest, 'utf-8')).toContain('./sub');
    } finally {
      await fsp.rm(repoRoot, { recursive: true, force: true });
    }
  });
});

describe('resolveProject', () => {
  let workRoot: string;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'resolve-project-find-'));
  });

  afterEach(async () => {
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  // A read-only command must not scaffold a project as a side effect of being
  // asked what is running. Structural rather than guarded: creation lives in
  // `resolveProjectForSetup`, which this does not call.
  it('reports rather than creating when there is no project', async () => {
    await expect(
      resolveProject({
        cwd: workRoot,
        interactive: false,
        projectDir: workRoot,
      }),
    ).rejects.toBeInstanceOf(GracefulExitError);

    expect(existsSync(path.join(workRoot, NOEMATA_PROJECT_CONFIG))).toBe(false);
  });

  it('adopts the project it is pointed at', async () => {
    await fsp.writeFile(path.join(workRoot, NOEMATA_PROJECT_CONFIG), '{}');

    const project = await resolveProject({
      cwd: workRoot,
      interactive: false,
      projectDir: workRoot,
    });

    expect(project.dir).toBe(path.resolve(workRoot));
  });
});
