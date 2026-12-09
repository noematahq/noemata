import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stripFrontmatter } from '@noemata/frames/shared/blocks/nodes/blocks/md/frontmatter.ts';

/** Workspace path of the shipped overview skill. */
const OVERVIEW_SKILL_PATH = '@frames/@noemata/noemata-overview.md';

/** Returns the overview skill body, or `null` when the file is missing or empty. */
export async function readOverviewSkill(cwd: string): Promise<string | null> {
  try {
    const raw = await readFile(join(cwd, OVERVIEW_SKILL_PATH), 'utf8');
    return stripFrontmatter(raw).trim() || null;
  } catch {
    return null;
  }
}
