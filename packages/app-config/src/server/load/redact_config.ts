import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { REDACTED, SECRET_FIELD_NAMES } from '@noemata/std/secret_fields.ts';

const SECRET_FIELDS = new Set<string>(SECRET_FIELD_NAMES);

/**
 * A deep copy of a config with every secret leaf replaced by {@link REDACTED},
 * for logging.
 *
 * Redact the config before formatting it into a log message. Pino redaction
 * only walks structured log fields, not the message string.
 *
 * Returns a copy — the caller's config is never mutated.
 */
export function redactConfig(value: unknown): unknown {
  return redact(value, '');
}

function redact(value: unknown, path: string): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redact(entry, path));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([field, child]) => {
      const childPath = path === '' ? field : `${path}.${field}`;
      if (SECRET_FIELDS.has(field) || childPath === 'encryption.key') {
        return [field, REDACTED];
      }
      return [field, redact(child, childPath)];
    }),
  );
}
