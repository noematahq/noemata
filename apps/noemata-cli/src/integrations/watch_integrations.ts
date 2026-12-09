import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import { Watcher } from '@noemata/watcher/watcher';
import type { Project } from '@noemata/project-config/project_config.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import type { InstallOptions } from '../init/install_options.ts';
import { installIntegrations } from './install_integrations.ts';
import { resolveVendoredPackageDir } from './package_dir.ts';
import { VENDORED_PACKAGE } from './vendored.ts';

export interface WatchIntegrationsOptions {
  project: Project;
  /** The CLI overrides for every install, such as `--no-external-edits`. */
  install: InstallOptions;
  logger: Logger;
  /** Stops the watch; an install in flight ends with it. */
  signal: AbortSignal;
  /** Quiet time in ms before a change triggers an install. */
  debounceMs?: number;
}

const DEFAULT_DEBOUNCE_MS = 150;

/**
 * A path in the shipped integrations package is pack content when one of its
 * segments is `frames` or `skills`. Operates on the watcher's root-relative
 * path, so it holds regardless of symlinks in the package path.
 */
function isPackContent(relativePath: string): boolean {
  const segments = relativePath.split('/');
  return segments.includes('frames') || segments.includes('skills');
}

/**
 * Watch the sources of the project's integrations and run
 * {@link installIntegrations} whenever a frame pack or skill file changes,
 * until {@link WatchIntegrationsOptions.signal} aborts. The sources are the
 * integrations package that ships with the CLI, which holds the core packs and
 * every shipped integration, and the `frames/` and `skills/` directories of
 * every other enabled integration, such as a package linked with
 * `noemata integration add ../path`.
 *
 * The whole install runs on each change: it skips unchanged files, so tracking
 * which pack changed gains nothing. A running server picks up the installed
 * files through its own workspace watcher. Installs never write into the
 * watched sources, so there is no loop.
 */
export async function watchIntegrations(options: WatchIntegrationsOptions): Promise<void> {
  const { project, logger, signal } = options;
  const { enabled } = await resolveProjectIntegrations(project);
  const vendoredDir = resolveVendoredPackageDir(VENDORED_PACKAGE);
  const linkedDirs = enabled
    .filter((integration) => integration.source !== 'vendored')
    .flatMap((integration) => [integration.framesDir, integration.skillsDir])
    .filter((dir) => dir !== null);

  const install = async () => {
    try {
      await installIntegrations(project, {
        only: null,
        ...options.install,
        checks: 'none',
        logger,
        signal,
      });
    } catch (err) {
      clack.log.error(`Integration install failed: ${(err as Error).message}`);
    }
  };

  const watchers = [
    new Watcher(
      vendoredDir,
      async (events) => {
        if (events.some((event) => isPackContent(event.relativePath))) {
          await install();
        }
      },
      { debounceMs: options.debounceMs ?? DEFAULT_DEBOUNCE_MS, logger },
    ),
    ...[...new Set(linkedDirs)].map(
      (dir) =>
        new Watcher(dir, install, {
          debounceMs: options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
          logger,
        }),
    ),
  ];

  try {
    await Promise.all(watchers.map((watcher) => watcher.start()));
    clack.log.info(
      `Watching ${[vendoredDir, ...new Set(linkedDirs)].join(', ')} for frame pack and skill changes. Press Ctrl-C to stop.`,
    );
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  } finally {
    await Promise.all(watchers.map((watcher) => watcher.close()));
  }
}
