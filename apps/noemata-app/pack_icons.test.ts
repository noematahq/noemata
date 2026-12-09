import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isCuratedLucideIconName } from './src/browser/components/elements/util/curated_lucide_icon_names.ts';
import { LANGUAGE_ICON_NAMES } from './src/browser/components/elements/util/language_icon_names.ts';

const INTEGRATIONS = fileURLToPath(new URL('../../packages/integrations/', import.meta.url));

/**
 * Returns literal icon names from `icon_type` strings and `@block/icon`
 * shorthands. Other `icon` keys, such as `@block/graph`, name columns.
 */
function authoredIconNames(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(authoredIconNames);
  }
  if (value === null || typeof value !== 'object') {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) =>
    (key === 'icon_type' || key === '@block/icon') && typeof child === 'string'
      ? [child]
      : authoredIconNames(child),
  );
}

/** Returns icon names from a page's `icon` field and its blocks. */
function fileIconNames(path: string, document: unknown): string[] {
  const own =
    path.endsWith('.page.json') &&
    typeof document === 'object' &&
    document !== null &&
    'icon' in document &&
    typeof document.icon === 'string'
      ? [document.icon]
      : [];
  return [...own, ...authoredIconNames(document)];
}

/** Returns JSON file paths below `directory`, excluding `node_modules` and dot directories. */
function jsonFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : jsonFiles(path);
    }
    return entry.name.endsWith('.json') ? [path] : [];
  });
}

describe('integration pack icons', () => {
  // Names outside the curated Lucide set load the full icon set.
  it('uses curated Lucide icons or language marks', () => {
    const named = new Set(
      jsonFiles(INTEGRATIONS).flatMap((path) =>
        fileIconNames(path, JSON.parse(readFileSync(path, 'utf8'))),
      ),
    );
    const languages = new Set<string>(LANGUAGE_ICON_NAMES);
    expect(named.size).toBeGreaterThan(0);
    expect(
      [...named].filter((name) => !languages.has(name) && !isCuratedLucideIconName(name)).sort(),
    ).toEqual([]);
  });
});
