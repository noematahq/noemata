import { applyEdits, modify, type FormattingOptions } from 'jsonc-parser';

/** Type guard for a plain JSON object. */
export function isJSONObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((entry, index) => deepEqual(entry, b[index]));
  }
  if (isJSONObject(a) && isJSONObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && deepEqual(a[key], b[key]))
    );
  }
  return false;
}

/** 2-space indentation with LF newlines, matching what coding agents' own writers produce. */
const FORMATTING_OPTIONS: FormattingOptions = { insertSpaces: true, tabSize: 2, eol: '\n' };

/** A single key path to set (any `value`) or remove (`value === undefined`). */
interface JSONModification {
  path: (string | number)[];
  value: unknown;
}

/**
 * The minimal set of key modifications that turn `base` into `next`. Nested
 * plain objects are recursed into so only changed leaf keys are touched.
 */
function collectModifications(
  base: Record<string, unknown>,
  next: Record<string, unknown>,
  prefix: (string | number)[],
  out: JSONModification[],
): void {
  for (const key of Object.keys(next)) {
    const nextValue = next[key];
    const baseValue = base[key];
    const path = [...prefix, key];
    if (!(key in base)) {
      out.push({ path, value: nextValue });
    } else if (isJSONObject(baseValue) && isJSONObject(nextValue)) {
      collectModifications(baseValue, nextValue, path, out);
    } else if (!deepEqual(baseValue, nextValue)) {
      out.push({ path, value: nextValue });
    }
  }
  for (const key of Object.keys(base)) {
    if (!(key in next)) {
      out.push({ path: [...prefix, key], value: undefined });
    }
  }
}

/**
 * Apply modifications one at a time and recalculate offsets after each edit.
 * Each edit changes only its target key, preserving formatting elsewhere.
 */
function applyModifications(text: string, modifications: JSONModification[]): string {
  let out = text;
  for (const { path, value } of modifications) {
    out = applyEdits(out, modify(out, path, value, { formattingOptions: FORMATTING_OPTIONS }));
  }
  return out;
}

function parseJSON(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Merge an update into a strict-JSON settings file, such as an agent's
 * `settings.json`.
 *
 * `update` receives the parsed object (`{}` for an absent or empty file) and
 * returns the next object or `null` for no change. Invalid existing JSON returns
 * `null`. Existing files receive key-level edits that preserve formatting;
 * new files use two-space indentation and a trailing newline.
 */
export function mergeJSONSettings(
  current: string | null,
  update: (base: Record<string, unknown>) => Record<string, unknown> | null,
): string | null {
  const hasContent = current !== null && current.trim() !== '';
  let base: Record<string, unknown> = {};
  if (hasContent) {
    const parsed = parseJSON(current);
    if (!isJSONObject(parsed)) {
      return null;
    }
    base = parsed;
  }
  const next = update(base);
  if (next === null) {
    return null;
  }
  if (!hasContent) {
    return `${JSON.stringify(next, null, 2)}\n`;
  }
  const modifications: JSONModification[] = [];
  collectModifications(base, next, [], modifications);
  return applyModifications(current, modifications);
}
