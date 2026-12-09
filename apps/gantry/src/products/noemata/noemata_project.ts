import { parse as parseDotenv } from 'dotenv';
import type { ClickHouseTarget } from '../product.ts';
import { UnrepresentableEnvValueError } from '../product_errors.ts';

/**
 * The `noemata.json` gantry generates, mirroring the CLI's `ProjectConfig`.
 *
 * Declared here rather than imported: the CLI's workspace link resolves to its
 * publish directory, so its source types aren't reachable from this package.
 * `noemata_project.integration.test.ts` runs `noemata integration reinstall`
 * over this config instead, which validates it against the CLI's real schema.
 */
export interface NoemataProjectConfig {
  db: {
    clickhouse: {
      external: {
        hosts: string;
        native_port: number;
        default_database: string;
      };
    };
  };
  app: { local: { port: number; tls: 'mkcert' } };
  fs: { local: {} };
}

export interface NoemataProjectOptions {
  ch: ClickHouseTarget;
  port: number;
}

/**
 * Build the project gantry stands up.
 *
 * - `db.clickhouse.external` points at the gantry-configured ClickHouse.
 *   The project's server has no login, so the bench loads the dashboard
 *   without one.
 * - `app.local.tls: 'mkcert'` terminates h2 on a locally-trusted cert.
 * - `fs.local` serves `@frames/` directly from disk. The bench only renders
 *   frames.
 * - No `collect` block, deliberately. `integrations.installed` is an
 *   allowlist, and `noemata` and `opentelemetry` are the required integrations,
 *   so `noemata integration reinstall` installs exactly those two frame packs — the `@opentelemetry`
 *   pack the bench renders and the `@noemata` pack it imports — and configures
 *   no collector.
 */
export function buildNoemataProject(options: NoemataProjectOptions): NoemataProjectConfig {
  return {
    db: {
      clickhouse: {
        external: {
          hosts: `http://${options.ch.host}:${options.ch.httpPort}`,
          native_port: options.ch.nativePort,
          default_database: options.ch.database,
        },
      },
    },
    app: { local: { port: options.port, tls: 'mkcert' } },
    fs: { local: {} },
  };
}

/**
 * Returns the project's `.env` entries. Gantry uses its ClickHouse account
 * for both the current user and the instance identity. Password authentication
 * uses `NOEMATA_CH_USER` and `NOEMATA_CH_PASSWORD`; otherwise it uses the
 * `default` user with an empty password.
 */
export function buildNoemataProjectEnv(
  ch: ClickHouseTarget,
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const withPassword = ch.authentication === 'password';
  const username = withPassword ? (env.NOEMATA_CH_USER ?? 'default') : 'default';
  const password = withPassword ? (env.NOEMATA_CH_PASSWORD ?? '') : '';
  return {
    NOEMATA_USERNAME: username,
    NOEMATA_PASSWORD: password,
    NOEMATA_INSTANCE_IDENTITY_USERNAME: username,
    NOEMATA_INSTANCE_IDENTITY_PASSWORD: password,
  };
}

/**
 * Serializes `env` as a dotenv file. Each value is written in the first
 * quoting that dotenv reads back unchanged: single quotes, backticks, then
 * double quotes, which expand `\n`. Throws `UnrepresentableEnvValueError`
 * for a value that no quoting carries.
 */
export function serializeNoemataProjectEnv(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([key, value]) => {
      const line = [`'${value}'`, `\`${value}\``, `"${value}"`]
        .map((quoted) => `${key}=${quoted}`)
        .find((candidate) => parseDotenv(candidate)[key] === value);
      if (line === undefined) {
        throw new UnrepresentableEnvValueError(key);
      }
      return `${line}\n`;
    })
    .join('');
}
