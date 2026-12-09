import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NOEMATA_PROJECT_DIR_ENV } from '@noemata/app-config/config_files.ts';
import { ensureRunProjectDir } from './ensure_run_project_dir.ts';

describe('ensureRunProjectDir', () => {
  let root: string;
  let cwd: string;
  const previous = process.env[NOEMATA_PROJECT_DIR_ENV];

  beforeEach(async () => {
    delete process.env[NOEMATA_PROJECT_DIR_ENV];
    // macOS temp dirs are symlinked (/var → /private/var); resolve so the
    // expected value matches what `getProject` reports.
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'run-project-')));
    cwd = process.cwd();
  });

  afterEach(async () => {
    process.chdir(cwd);
    if (previous === undefined) {
      delete process.env[NOEMATA_PROJECT_DIR_ENV];
    } else {
      process.env[NOEMATA_PROJECT_DIR_ENV] = previous;
    }
    await fs.rm(root, { recursive: true, force: true });
  });

  async function project(name: string): Promise<string> {
    const dir = path.join(root, name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'noemata.json'), '{}', 'utf-8');
    return dir;
  }

  it('points at the project named by --project', async () => {
    const dir = await project('demo');
    process.chdir(root);
    await ensureRunProjectDir(['run', 'frame', '--project', 'demo']);
    expect(process.env[NOEMATA_PROJECT_DIR_ENV]).toBe(dir);
  });

  it('accepts the --project=<dir> spelling', async () => {
    const dir = await project('demo');
    process.chdir(root);
    await ensureRunProjectDir(['run', 'frame', '--project=demo']);
    expect(process.env[NOEMATA_PROJECT_DIR_ENV]).toBe(dir);
  });

  it('accepts the -p spelling', async () => {
    const dir = await project('demo');
    process.chdir(root);
    await ensureRunProjectDir(['run', 'frame', '-p', 'demo']);
    expect(process.env[NOEMATA_PROJECT_DIR_ENV]).toBe(dir);
  });

  it('walks up from the cwd when no --project is given', async () => {
    const dir = await project('demo');
    const nested = path.join(dir, 'nested', 'deeper');
    await fs.mkdir(nested, { recursive: true });
    process.chdir(nested);
    await ensureRunProjectDir(['run', 'frame']);
    expect(process.env[NOEMATA_PROJECT_DIR_ENV]).toBe(dir);
  });

  it('leaves an already-set variable alone, so a caller can pin it', async () => {
    await project('demo');
    process.env[NOEMATA_PROJECT_DIR_ENV] = '/pinned';
    process.chdir(root);
    await ensureRunProjectDir(['run', 'frame', '--project', 'demo']);
    expect(process.env[NOEMATA_PROJECT_DIR_ENV]).toBe('/pinned');
  });

  it('sets nothing when no project can be found — the command reports that itself', async () => {
    process.chdir(root);
    await ensureRunProjectDir(['run', 'frame']);
    expect(process.env[NOEMATA_PROJECT_DIR_ENV]).toBeUndefined();
  });
});
