import isPlainObject from 'lodash-es/isPlainObject.js';
import type { Logger } from '@noemata/telemetry/logger';
import type { Schema } from '@noemata/tinyschema';
import { propertyKeysOf, resolveSchemaAtPath } from '@noemata/tinyschema';

export interface ParseEnvVarsOptions {
  /**
   * Schema used to resolve variable names to config paths. Schema lookup
   * distinguishes path separators from underscores in authored `snake_case`
   * keys, such as `default_database`.
   */
  schema: Schema;
  /** Where variables that address the config but resolve to nothing are reported. */
  logger: Logger;
  /** Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

/**
 * Parse `NOEMATA_*` environment variables into a nested config object
 * (e.g. `NOEMATA_API_SERVER_PORT` → `{ api: { server: { port: … } } }`).
 * Values are JSON-parsed when possible so booleans, numbers and arrays come
 * through with their proper types; otherwise they stay strings.
 *
 * The name is matched against `schema` segment by segment, preferring the
 * longest declared key. For example:
 * `NOEMATA_DB_CLICKHOUSE_DEFAULT_DATABASE` sets `db.clickhouse.default_database`
 * rather than a nonexistent `db.clickhouse.default.database`. Under an open map
 * (`additionalProperties`, e.g. `db.clickhouse.query_settings`) the rest of the
 * name becomes one key, since the schema declares no names to match there.
 *
 * Process-level variables such as `NOEMATA_PROJECT_DIR` also use the `NOEMATA_`
 * prefix. Names with no matching first segment are skipped. Names that match a
 * config path prefix but fail later are logged as invalid config overrides.
 */
export function parseEnvVars(options: ParseEnvVarsOptions): Record<string, unknown> {
  const { schema, logger, env = process.env } = options;
  const result: Record<string, unknown> = {};

  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || !name.startsWith('NOEMATA_')) {
      continue;
    }

    const segments = name.toLowerCase().split('_').slice(1);
    if (segments.length === 0) {
      continue;
    }

    const configPath = resolveConfigPath(schema, segments);
    if (configPath === undefined) {
      reportUnresolved({ schema, name, segments, logger });
      continue;
    }

    // Try to parse value as JSON for complex types, otherwise use string
    let parsedValue: unknown = value;
    try {
      parsedValue = JSON.parse(value);
    } catch {
      // Keep as string if not valid JSON
    }

    setPath(result, configPath, parsedValue);
  }

  return result;
}

/**
 * Resolve lowercased name segments to one config path. Return `undefined` when
 * no path matches or when several paths match.
 */
function resolveConfigPath(schema: Schema, segments: string[]): string[] | undefined {
  const matches: string[][] = [];

  for (const key of propertyKeysOf(schema)) {
    const keySegments = key.split('_');
    if (keySegments.length > segments.length) {
      continue;
    }
    if (!keySegments.every((segment, index) => segment === segments[index])) {
      continue;
    }

    const rest = segments.slice(keySegments.length);
    if (rest.length === 0) {
      matches.push([key]);
      continue;
    }

    const childSchema = resolveSchemaAtPath(schema, [key]);
    if (childSchema === undefined) {
      continue;
    }
    const childPath = resolveConfigPath(childSchema, rest);
    if (childPath !== undefined) {
      matches.push([key, ...childPath]);
    }
  }

  if (matches.length === 1) {
    return matches[0];
  }
  if (matches.length > 1) {
    return undefined;
  }

  // Open maps accept the remaining name as one key when no declared key matches.
  const joined = segments.join('_');
  return resolveSchemaAtPath(schema, [joined]) === undefined ? undefined : [joined];
}

/**
 * Log an unresolved config variable with its longest matching prefix and the
 * keys available under that prefix. Ignore process-level names with no match.
 */
function reportUnresolved(options: {
  schema: Schema;
  name: string;
  segments: string[];
  logger: Logger;
}): void {
  const { schema, name, segments, logger } = options;

  for (let length = segments.length - 1; length > 0; length--) {
    const prefix = resolveConfigPath(schema, segments.slice(0, length));
    if (prefix === undefined) {
      continue;
    }
    const node = resolveSchemaAtPath(schema, prefix);
    const known = node === undefined ? [] : propertyKeysOf(node).sort();
    logger.warn(
      `Ignoring ${name}: \`${prefix.join('.')}\` resolves, but ` +
        `\`${segments.slice(length).join('_')}\` matches no key under it` +
        (known.length > 0 ? ` (known keys: ${known.join(', ')})` : '') +
        '.',
    );
    return;
  }
}

function setPath(target: Record<string, unknown>, path: string[], value: unknown): void {
  let current = target;
  for (let i = 0; i < path.length - 1; i++) {
    const segment = path[i];
    const next = current[segment];
    // A shorter variable may already have claimed this path as a leaf (only
    // possible around an open map, where both the map and a key in it are
    // addressable). Deeper wins; the merge below still layers over the files.
    if (!isPlainObject(next)) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }
  current[path[path.length - 1]] = value;
}
