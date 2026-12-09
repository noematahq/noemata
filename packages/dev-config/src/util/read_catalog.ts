import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYAML } from 'yaml';

/** The `catalog:` versions in `pnpm-workspace.yaml` under `repoRoot`, by package name. */
export function readCatalog(repoRoot: string): Record<string, string> {
  const workspace = parseYAML(readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8')) as {
    catalog?: Record<string, string>;
  };
  return workspace.catalog ?? {};
}
