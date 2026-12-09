import * as clack from '@clack/prompts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { NOEMATA_PASSWORD, NOEMATA_USERNAME } from '../../../project/current_user.ts';
import { isManagedClickHouse } from '../../../project/db/derive_clickhouse_db.ts';
import { detectClickHouseCompatibility } from '../../../project/db/detect_clickhouse_compatibility.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { withInterruptSignal } from '../../../util/with_interrupt_signal.ts';
import { DEFAULT_CLICKHOUSE_ACCOUNT } from '../../env/account_credentials.ts';

/** The integration whose settings hold `compatibility`. */
const CLICKHOUSE_INTEGRATION = 'clickhouse';

/**
 * Sets `integrations.installed.clickhouse.compatibility` to the oldest
 * `major.minor` release of an external ClickHouse.
 *
 * - The step runs only when the `clickhouse` integration is installed and the
 *   database is external. A managed ClickHouse is not running yet.
 * - An unset value takes the detected release. A different recorded value is
 *   replaced only when the user agrees; without `interactive`, the step keeps
 *   it and prints both releases.
 * - When no version can be read, the recorded value is kept and the step
 *   prints the reason.
 *
 * `pendingEnv` holds the account the wizard collected but has not written to
 * `.env` yet. When it is `null`, the step reads `.env` and lets process
 * environment values override it.
 */
export async function runClickHouseCompatibilityStep(
  config: ProjectConfig,
  options: {
    envFile: string;
    pendingEnv: Readonly<Record<string, string>> | null;
    /** The worktree port offset of the project. */
    portOffset: number;
    /** Whether the step may ask before replacing a recorded release. */
    interactive: boolean;
  },
): Promise<ProjectConfig> {
  const settings = config.integrations?.installed?.[CLICKHOUSE_INTEGRATION];
  if (!config.db || isManagedClickHouse(config.db) || settings === undefined) {
    return config;
  }
  const db = config.db;
  const env = options.pendingEnv ?? { ...(await readEnvFile(options.envFile)), ...process.env };
  const auth = {
    username: env[NOEMATA_USERNAME] ?? DEFAULT_CLICKHOUSE_ACCOUNT.username,
    password: env[NOEMATA_PASSWORD] ?? DEFAULT_CLICKHOUSE_ACCOUNT.password,
  };
  const recorded = typeof settings.compatibility === 'string' ? settings.compatibility : null;

  const detection = await withInterruptSignal((signal) =>
    detectClickHouseCompatibility(db, options.portOffset, auth, signal),
  );
  if ('unreachable' in detection) {
    clack.log.warn(
      `Cannot read the ClickHouse version (${detection.unreachable.reason}). ` +
        (recorded === null
          ? 'integrations.installed.clickhouse.compatibility stays unset.'
          : `integrations.installed.clickhouse.compatibility stays ${recorded}.`),
    );
    return config;
  }
  const detected = detection.detected.version;
  if (recorded === detected) {
    return config;
  }
  if (recorded !== null && !options.interactive) {
    clack.log.warn(
      `ClickHouse runs ${detected}, and integrations.installed.clickhouse.compatibility is ${recorded}. ` +
        'Run `noemata config` to record the running release.',
    );
    return config;
  }
  if (recorded !== null) {
    const replace = answerOrExit(
      await clack.confirm({
        message: `ClickHouse runs ${detected}, and the ClickHouse integration records compatibility ${recorded}. Record ${detected}?`,
        initialValue: true,
      }),
    );
    if (!replace) {
      return config;
    }
  }
  return {
    ...config,
    integrations: {
      ...config.integrations,
      installed: {
        ...config.integrations?.installed,
        [CLICKHOUSE_INTEGRATION]: { ...settings, compatibility: detected },
      },
    },
  };
}
