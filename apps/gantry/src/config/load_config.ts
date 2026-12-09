import { existsSync } from 'node:fs';
import path from 'node:path';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { loadConfigFile } from '@noemata/app-config/load/load_config_file.ts';
import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';
import {
  DEFAULT_BENCH_OPTIONS,
  gantryConfigSchema,
  type GantryConfig,
  type ResolvedGantryConfig,
} from './gantry_config.ts';
import { GantryConfigInvalidError, GantryConfigNotFoundError } from './gantry_config_errors.ts';

const CONFIG_FILE_NAMES = ['gantry.json', 'gantry.yml', 'gantry.yaml'] as const;

const validator = createValidatorFromSchema(gantryConfigSchema);

/**
 * The `--config` flag, shared by every command so its name and help text can't
 * drift between them.
 */
export const CONFIG_OPTION = {
  config: {
    type: 'string',
    short: 'c',
    description: 'Path to the gantry config (default: ./gantry.json).',
  },
} satisfies RunOptionsConfig;

/**
 * Resolve the gantry config path: the explicit `--config` value when given,
 * otherwise the first `gantry.{json,yml,yaml}` in `cwd`.
 *
 * @throws {GantryConfigNotFoundError} when no candidate exists.
 */
export function resolveConfigPath(cwd: string, explicit?: string): string {
  if (explicit) {
    return path.resolve(cwd, explicit);
  }
  for (const name of CONFIG_FILE_NAMES) {
    const candidate = path.join(cwd, name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new GantryConfigNotFoundError({ path: path.join(cwd, CONFIG_FILE_NAMES[0]) });
}

/**
 * Read, parse (JSON or YAML), validate, and default-fill a gantry config file.
 *
 * @throws {GantryConfigNotFoundError} when the file can't be read.
 * @throws {GantryConfigInvalidError} when it doesn't satisfy the schema.
 */
export async function loadGantryConfig(configPath: string): Promise<ResolvedGantryConfig> {
  if (!existsSync(configPath)) {
    throw new GantryConfigNotFoundError({ path: configPath });
  }
  // A parse or unsupported-extension failure propagates as-is: it is a bad file,
  // not a missing one, and its message already says which. Widened to `unknown`
  // so the shape comes from the validator below, not from the loader's return.
  const parsed: unknown = await loadConfigFile(configPath);

  const result = validator.validate(parsed);
  if (!result.valid) {
    throw new GantryConfigInvalidError({ path: configPath, issues: result.errors });
  }

  const config = parsed as GantryConfig;
  return { ...config, bench: { ...DEFAULT_BENCH_OPTIONS, ...config.bench } };
}
