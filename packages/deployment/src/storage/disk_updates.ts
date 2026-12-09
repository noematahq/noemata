import type { DBChannels } from '@noemata/client/types.ts';
import { applyDraftUpdate, planDraftUpdate } from '@noemata/cwd/deployment/draft_update';
import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import type { PathChangeSource } from '@noemata/cwd/file_layer/changes';
import { draftsOnDisk } from '@noemata/app-config/config/app/fs_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { ActivityPoll, type ActivityPollOptions } from '@noemata/std/activity_poll.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { WatcherPool } from '../watchers/watcher_pool.ts';
import { openStandingDeployment } from './open_standing_deployment.ts';
import type { APIRequestFileLayerFactory } from './server_file_storage.ts';

/**
 * The head is read every 10 seconds while there is activity. After 2 minutes
 * without activity, the interval doubles after each read, up to a minute.
 * Editors and agents read the files on disk without reporting activity. The
 * maximum interval keeps those files at most a minute behind the head.
 */
const DISK_UPDATE_SCHEDULE: DiskUpdateSchedule = {
  activeMs: 10_000,
  idleAfterMs: 2 * 60_000,
  maxMs: 60_000,
};

export type DiskUpdateSchedule = Pick<ActivityPollOptions, 'activeMs' | 'idleAfterMs' | 'maxMs'>;

export interface DiskUpdatesOptions {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  /** The changes on disk, which count as activity, or `null` when no disk watcher is available. */
  changes: PathChangeSource | null;
  schedule: DiskUpdateSchedule;
  logger: Logger;
  signal: AbortSignal;
}

/**
 * Writes each new revision to the files of a disk draft that still equal
 * their base, and adds the revision's files that are not on disk. Tools that
 * read the project directory then see the files the browser shows. The head
 * is read on the `schedule` of an `ActivityPoll`. A change on disk and a call
 * to {@link active} count as activity. An update is planned only when the
 * head or the disk changed since the last update. When the draft and the
 * revision both changed a path, the file on disk is left unchanged and the
 * path is logged as a conflict.
 */
export class DiskUpdates {
  private readonly options: DiskUpdatesOptions;
  private readonly poll: ActivityPoll;
  /** The ID of the revision the last update was planned for. */
  private updatedTo: string | null = null;
  /** Whether the disk changed after the last update was planned. */
  private changed = true;
  /**
   * The sorted paths of the last logged conflicts, joined by newlines. A set
   * of conflicts is logged only when it differs from this one.
   */
  private logged = '';
  private readonly updated = new Set<(revision: string) => void>();

  constructor(options: DiskUpdatesOptions) {
    this.options = options;
    this.poll = new ActivityPoll({
      poll: (signal) => this.update(signal),
      ...options.schedule,
      first: 'now',
      onError: (error) =>
        options.logger.warn(error, 'The disk could not be updated to the latest revision'),
      signal: options.signal,
    });
    const unsubscribe = options.changes?.subscribe(() => {
      this.changed = true;
      this.poll.active();
    });
    if (unsubscribe !== undefined) {
      options.signal.addEventListener('abort', unsubscribe, { once: true });
    }
  }

  /** Reports activity, such as a request that reads or writes the working directory. */
  active(): void {
    this.poll.active();
  }

  /**
   * Calls `listener` with the revision id after an update moved the checkout
   * to another revision or wrote files, once the tracked revision is
   * recorded. Returns the unsubscribe function.
   */
  onUpdated(listener: (revision: string) => void): () => void {
    this.updated.add(listener);
    return () => {
      this.updated.delete(listener);
    };
  }

  /** Resolves when the running update, if any, finishes. No update starts after `signal` aborts. */
  settled(): Promise<void> {
    return this.poll.settled();
  }

  private async update(signal: AbortSignal): Promise<void> {
    const { draft, history, logger } = this.options;
    const head = await history.headID(signal);
    if (head === this.updatedTo && !this.changed) {
      return;
    }
    this.changed = false;
    const plan = await planDraftUpdate({ draft, history, signal });
    const report = await applyDraftUpdate({ plan, draft, history, conflicts: 'keep', signal });
    const moved = this.updatedTo !== plan.revision.id;
    this.updatedTo = plan.revision.id;
    if (moved || report.taken.length > 0) {
      // The tracked revision is recorded, so a reader that lists now is served at it.
      this.updated.forEach((listener) => listener(plan.revision.id));
    }
    if (report.taken.length > 0) {
      logger.info(
        { revision: plan.revision.id, paths: report.taken.map((path) => path.path).join(', ') },
        `Updated ${report.taken.length} file(s) on disk to revision ${plan.revision.id}`,
      );
    }
    const conflicts = report.conflicts.map((conflict) => conflict.path).sort();
    if (conflicts.join('\n') !== this.logged) {
      this.logged = conflicts.join('\n');
      if (conflicts.length > 0) {
        logger.warn(
          { revision: plan.revision.id, paths: conflicts.join(', ') },
          `${conflicts.length} file(s) changed both on disk and in revision ${plan.revision.id}. The files on disk were not updated.`,
        );
      }
    }
  }
}

/**
 * Starts the disk updates of a server whose drafts are on disk. The updates
 * read the deployment as the database instance identity and write to the
 * disk draft that the API requests share. Returns `null` when the drafts are
 * in the file store.
 */
export async function startDiskUpdates(options: {
  config: SingleTenantAppConfig;
  /** The project directory the server runs for. */
  projectDir: string;
  channels: DBChannels;
  fileLayers: APIRequestFileLayerFactory;
  watcherPool: WatcherPool;
  logger: Logger;
  /** Aborts when the server stops. */
  signal: AbortSignal;
}): Promise<DiskUpdates | null> {
  const { config, projectDir, watcherPool, signal } = options;
  if (!draftsOnDisk(config.fs)) {
    return null;
  }
  const logger = options.logger.child('disk_updates');
  const [deployment, draft, watcher] = await Promise.all([
    openStandingDeployment({ config, projectDir, channels: options.channels, signal }),
    options.fileLayers.diskDraft(),
    watcherPool.acquire(projectDir).catch((error: unknown) => {
      logger.warn(
        ensureError(error),
        'The disk watcher is unavailable, so only working-directory requests count as activity for disk updates',
      );
      return null;
    }),
  ]);
  if (watcher !== null) {
    signal.addEventListener('abort', () => watcher.release(), { once: true });
  }
  return new DiskUpdates({
    draft,
    history: deployment.history,
    changes: watcher?.source ?? null,
    schedule: DISK_UPDATE_SCHEDULE,
    logger,
    signal,
  });
}
