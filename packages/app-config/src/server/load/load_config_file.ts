import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'yaml';
import { unflatten } from '@noemata/std/unflatten.ts';

/**
 * Load a config file (JSON or YAML), returning a fully-nested object.
 *
 * YAML files may use dotted-key shorthand (`db.clickhouse.hosts: …`),
 * which is unflattened into nested objects before returning.
 */
export async function loadConfigFile(filePath: string): Promise<Record<string, unknown>> {
  const content = await fs.readFile(filePath, 'utf-8');
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.json') {
    return JSON.parse(content) as Record<string, unknown>;
  } else if (ext === '.yaml' || ext === '.yml') {
    const parsed = yaml.parse(content, {}) as Record<string, unknown> | null;
    return parsed ? unflatten(parsed) : {};
  } else {
    throw new Error(`Unsupported config file extension: ${ext}`);
  }
}
