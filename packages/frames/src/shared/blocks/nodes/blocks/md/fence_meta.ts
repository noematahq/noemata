/**
 * The attributes carried in a fenced code block's info string — the part after
 * the language word, e.g. `block title="…" frame="…"` or `json no-validate`.
 * Parsing is generic: every attribute is returned, keyed by name, and callers
 * pick out the ones they use. Four forms are recognized:
 *
 * - `key="value"` / `key=value` → string (quoted values may contain spaces).
 * - `key` → boolean `true` (a flag).
 * - `no-key` → boolean `false` (a negated flag, so `no-validate` → `validate: false`).
 */
export type FenceValue = string | boolean;

/** One attribute: a key, then an optional `="value"` / `=value`. */
const ATTR_PATTERN = /([\w-]+)(?:=(?:"((?:[^"\\]|\\.)*)"|(\S+)))?/g;

function escapeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function unescapeValue(value: string): string {
  return value.replace(/\\(["\\])/g, '$1');
}

/**
 * Parse the attributes after the language word of a fence info string. The
 * leading language word (e.g. `block`, `json`) is skipped; everything after it
 * is parsed into a record of string or boolean values (see {@link FenceValue}).
 */
export function parseFenceMeta(info: string): Record<string, FenceValue> {
  const meta: Record<string, FenceValue> = {};
  for (const match of info.replace(/^\s*\S+/, '').matchAll(ATTR_PATTERN)) {
    const [, key, quoted, unquoted] = match;
    if (quoted !== undefined) {
      meta[key] = unescapeValue(quoted);
    } else if (unquoted !== undefined) {
      meta[key] = unquoted;
    } else if (key.startsWith('no-') && key.length > 3) {
      meta[key.slice(3)] = false;
    } else {
      meta[key] = true;
    }
  }
  return meta;
}

/**
 * Serialize attributes to the suffix of a fence info string: a leading space per
 * entry (or '' when none). Strings become `key="value"` (escaped), `true`
 * becomes a bare `key`, and `false` becomes `no-key`; `undefined`/empty strings
 * are skipped. Round-trips through {@link parseFenceMeta}.
 */
export function serializeFenceMeta(meta: Record<string, FenceValue | undefined>): string {
  return Object.entries(meta)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) =>
      typeof value === 'string'
        ? ` ${key}="${escapeValue(value)}"`
        : value
          ? ` ${key}`
          : ` no-${key}`,
    )
    .join('');
}
