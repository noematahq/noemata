import type { Logger } from '@noemata/telemetry/logger';
import { loadConfigFile } from './load_config_file.ts';

/**
 * One layer of a merged config: a path to a YAML/JSON file, or a config object
 * the caller already holds. The inline form exists for a layer that isn't on
 * disk yet — the CLI predicting the server's config has to merge the
 * `server.yml` it is *about* to write in the position the file will occupy,
 * since the copy on disk still describes the previous run.
 */
export type ConfigSource = string | Record<string, unknown>;

/**
 * Read every source in `sources`, tolerating missing files (a missing file is
 * logged at debug and skipped); inline configs pass through as they are. Any
 * other read/parse error is logged and rethrown. Results preserve the input
 * order so later sources override earlier ones during merge.
 */
export async function loadConfigSources({
  sources,
  logger,
}: {
  sources: ConfigSource[];
  logger: Logger;
}): Promise<Record<string, unknown>[]> {
  const loaded = await Promise.all(
    sources.map(async (source) => {
      if (typeof source !== 'string') {
        return source;
      }
      try {
        const config = await loadConfigFile(source);
        logger.debug('Loaded config file', { file: source });
        return config;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          logger.debug(`Config file ${source} not found, skipping`);
          return undefined;
        }
        logger.warn(new Error(`Failed to load config file ${source}`, { cause: error }));
        throw error;
      }
    }),
  );

  return loaded.filter((config): config is Record<string, unknown> => config !== undefined);
}
