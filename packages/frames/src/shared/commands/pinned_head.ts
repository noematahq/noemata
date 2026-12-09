import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';

/**
 * Requires a pinned `revision` to match the deployment head returned by
 * `readHead`. Throws a `409` `CommandFailedError` when the head differs or is
 * absent. Does not read the head when `revision` is `latest`.
 */
export async function assertPinnedAtHead(
  revision: DeploymentRevisionSelector,
  readHead: () => Promise<string | null>,
): Promise<void> {
  if (revision === 'latest') {
    return;
  }
  const head = await readHead();
  if (head !== revision.pinned.id) {
    throw new CommandFailedError(
      `The workspace is at revision ${revision.pinned.id}, the deployment is at ${head ?? 'no revision'}. Refresh and run the command again.`,
      { statusCode: 409 },
    );
  }
}
