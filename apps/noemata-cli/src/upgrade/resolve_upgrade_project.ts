import fs from 'node:fs/promises';
import path from 'node:path';
import { parseProjectConfig } from '@noemata/project-config/parse_project_config.ts';
import { getWorktreeNameForPath } from '@noemata/workspace/worktree.ts';
import { InvalidProjectConfigError } from '@noemata/project-config/project_config_errors.ts';
import { readProjectLocalConfig } from '../project/project_files.ts';
import { resolveProject, type FindProjectOptions } from '../project/resolve_project.ts';
import { upgradeProjectConfig } from './migrations/0001_project_config.ts';

/** Resolves legacy project options in memory; the upgrade writes them only after publication. */
export async function resolveUpgradeProject(options: FindProjectOptions) {
  try {
    return await resolveProject(options);
  } catch (error) {
    if (!InvalidProjectConfigError.is(error)) {
      throw error;
    }
    const contents = await fs.readFile(error.file, 'utf8');
    const updated = upgradeProjectConfig(contents);
    if (updated === contents) {
      throw error;
    }
    const directory = path.dirname(error.file);
    return {
      name: path.basename(directory),
      dir: directory,
      config: parseProjectConfig(updated, error.file),
      local: await readProjectLocalConfig(directory),
      worktreeName: getWorktreeNameForPath(directory),
    };
  }
}
