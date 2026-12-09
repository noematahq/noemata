import fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parse as parseDotenv } from 'dotenv';
import { withFileLock } from '@noemata/std/server/file_lock.ts';
import { FileLockTimeoutError } from '@noemata/std/server/file_lock_errors.ts';
import { EnvFileConflictError, UnrepresentableEnvValueError } from './env_file_errors.ts';

/** The name of a project's env file, in the project directory. */
export const ENV_FILE_NAME = '.env';

/** File mode for `.env`, which can contain database and session secrets. */
const ENV_FILE_MODE = 0o600;

/** Characters allowed in unquoted values parsed by {@link readEnvFile}. */
const BARE_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * Read `.env` from {@link filePath} into a key/value map. Returns an empty
 * object if the file does not exist.
 */
export async function readEnvFile(filePath: string): Promise<Record<string, string>> {
  return parseDotenv(await readFileOrEmpty(filePath));
}

/**
 * Merges {@link updates} into `.env` at {@link filePath}. An `undefined` value
 * removes a key; new keys are appended. Unchanged lines retain their text.
 * Writers on one host serialize on `<filePath>.lock` ({@link withFileLock}). The new contents go to
 * a temporary file with {@link ENV_FILE_MODE} permissions, which then replaces
 * `.env`. Throws {@link EnvFileConflictError} when another writer holds the
 * lock for too long.
 */
export async function updateEnvFile(
  filePath: string,
  updates: Record<string, string | undefined>,
): Promise<void> {
  try {
    await withFileLock(filePath, () => writeMergedEnvFile(filePath, updates));
  } catch (error) {
    if (FileLockTimeoutError.is(error)) {
      throw new EnvFileConflictError(filePath, { cause: error });
    }
    throw error;
  }
}

/** Writes `.env` with {@link updates} merged in; the caller holds the lock. */
async function writeMergedEnvFile(
  filePath: string,
  updates: Record<string, string | undefined>,
): Promise<void> {
  const original = await readFileOrEmpty(filePath);
  const updated = mergeEnvText(original, updates);
  if (updated === original) {
    await ensureEnvFilePermissions(filePath);
    return;
  }
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, updated, {
      encoding: 'utf-8',
      mode: ENV_FILE_MODE,
      flag: 'wx',
    });
    await fsp.rename(temporary, filePath);
  } finally {
    await fsp.rm(temporary, { force: true });
  }
}

/** Returns `text` with {@link updates} merged in, as {@link updateEnvFile} writes it. */
function mergeEnvText(text: string, updates: Record<string, string | undefined>): string {
  const segments = splitEnvSegments(text);
  const pending = new Map(Object.entries(updates));
  const seen = new Set<string>();

  const kept: string[] = [];
  for (const segment of segments) {
    const key = segment.key;
    if (key === null || !pending.has(key)) {
      kept.push(segment.text);
      continue;
    }
    // Keep one assignment at the first position; later assignments would override it.
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const value = pending.get(key);
    if (value !== undefined) {
      kept.push(`${segment.prefix}${formatEnvValue(segment.prefix, key, value)}`);
    }
  }

  for (const [key, value] of pending) {
    if (!seen.has(key) && value !== undefined) {
      kept.push(`${key}=${formatEnvValue(`${key}=`, key, value)}`);
    }
  }
  return kept.length > 0 ? `${kept.join('\n')}\n` : '';
}

/** Sets `.env` permissions to {@link ENV_FILE_MODE}. Does nothing if the file is missing. */
export async function ensureEnvFilePermissions(filePath: string): Promise<void> {
  try {
    await fsp.chmod(filePath, ENV_FILE_MODE);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
}

async function readFileOrEmpty(filePath: string): Promise<string> {
  try {
    return await fsp.readFile(filePath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }
    throw err;
  }
}

interface EnvSegment {
  /** The assigned key, or `null` for a line without a parsed assignment. */
  key: string | null;
  /** Assignment text before the value, preserved when the value changes. */
  prefix: string;
  /** Original text, including all lines of a quoted value. */
  text: string;
}

/** Start of an assignment line accepted by dotenv. */
const ASSIGNMENT = /^\s*(?:export\s+)?([\w.-]+)(?:\s*=|:\s)/;

/** Splits `.env` text into assignment and non-assignment segments. */
function splitEnvSegments(content: string): EnvSegment[] {
  if (content === '') {
    return [];
  }
  // Drop the final empty element from a trailing newline.
  const lines = content.split('\n');
  if (lines.at(-1) === '') {
    lines.pop();
  }

  const segments: EnvSegment[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = ASSIGNMENT.exec(lines[i]);
    if (!match) {
      segments.push({ key: null, prefix: '', text: lines[i] });
      continue;
    }
    const quote = openingQuote(lines[i].slice(match[0].length));
    const closingLine = quote === null ? -1 : findClosingQuote(lines, i + 1, quote);
    const end = closingLine === -1 ? i : closingLine;
    segments.push({
      key: match[1],
      prefix: match[0],
      text: lines.slice(i, end + 1).join('\n'),
    });
    i = end;
  }
  return segments;
}

/**
 * Index of the first line at or after {@link from} that closes {@link quote},
 * or `-1` when none does.
 */
function findClosingQuote(lines: string[], from: number, quote: string): number {
  for (let i = from; i < lines.length; i++) {
    if (lines[i].includes(quote)) {
      return i;
    }
  }
  return -1;
}

/**
 * The quote character a value opens with and does not close on the same line,
 * or `null` when the value is unquoted or self-contained.
 */
function openingQuote(rawValue: string): string | null {
  const trimmed = rawValue.trimStart();
  const quote = trimmed[0];
  if (quote !== '"' && quote !== "'" && quote !== '`') {
    return null;
  }
  return trimmed.indexOf(quote, 1) === -1 ? quote : null;
}

/**
 * Formats {@link value} for an assignment beginning with {@link assignment}.
 * Verifies that dotenv reads the value back unchanged.
 *
 * @throws {UnrepresentableEnvValueError} when no supported spelling round-trips.
 */
function formatEnvValue(assignment: string, key: string, value: string): string {
  for (const candidate of spellings(value)) {
    // Check the complete assignment because dotenv parses `export KEY=` and `KEY: ` separately.
    if (parseDotenv(`${assignment}${candidate}`)[key] === value) {
      return candidate;
    }
  }
  throw new UnrepresentableEnvValueError(key);
}

/** Candidate spellings for {@link value}, cheapest and most readable first. */
function* spellings(value: string): Generator<string> {
  if (BARE_SAFE.test(value)) {
    yield value;
  }
  yield `'${value}'`;
  yield `"${value.replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
}
