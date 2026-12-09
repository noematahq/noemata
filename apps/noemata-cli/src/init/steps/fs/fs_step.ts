import * as clack from '@clack/prompts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { ProjectFSConfig } from '@noemata/project-config/fs/fs_config.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';

type FSChoice = 'local' | 'remote_disk' | 'remote';

/**
 * Asks where the deployment and the drafts are stored.
 *
 * - `local` (default): the deployment and the draft are in this directory,
 *   without a file store in the database. The server must run on this host,
 *   which `noemata compose up` does.
 * - `remote_disk`: the deployment is in the database's file store, and the
 *   draft is this directory (`fs.remote.disk`).
 * - `remote`: the deployment and each user's draft are in the file store,
 *   and the browser is the only client.
 */
export async function runFSStep(
  existing?: ProjectConfig,
): Promise<ProjectConfig & { fs: ProjectFSConfig }> {
  const previous = existing?.fs;
  const initialValue: FSChoice =
    previous && 'remote' in previous
      ? previous.remote.disk === true
        ? 'remote_disk'
        : 'remote'
      : 'local';

  const choice = answerOrExit(
    await clack.select<FSChoice>({
      message: 'Where should workspace files live?',
      options: [
        {
          value: 'local',
          label: 'This directory',
          hint: 'The server reads and writes these files directly, with no file store in the database',
        },
        {
          value: 'remote_disk',
          label: 'Database, drafted here',
          hint: 'You edit this directory and `noemata publish` stores revisions in the database',
        },
        {
          value: 'remote',
          label: 'Database only',
          hint: 'Browse and edit in the app; nothing is written to this directory',
        },
      ],
      initialValue,
    }),
  );

  const fs: ProjectFSConfig =
    choice === 'local' ? { local: {} } : { remote: choice === 'remote_disk' ? { disk: true } : {} };

  return { ...existing, fs };
}
