import fsp from 'node:fs/promises';
import {
  adHocTablePage,
  type PageOverride,
} from '@noemata/frames/shared/runner/render_override.ts';
import { readStdin } from '../util/read_stdin.ts';

/** The three ways to say what to render instead of the target's own page. */
export interface RenderOverrideInputs {
  /** `--page`: a block or page definition, inline / from a file / from stdin. */
  page: string | undefined;
  /** `--sql`: semantic SQL, written against the view's tables and columns. */
  sql: string | undefined;
  /** `--expr`: a table-valued `@expr/*`, as inline JSON. */
  expr: string | undefined;
}

/** Returns the page supplied through `--page`, `--sql`, or `--expr`, or `null` when none is set. */
export async function readPageOverride(inputs: RenderOverrideInputs): Promise<PageOverride | null> {
  const given = (['page', 'sql', 'expr'] as const).filter((flag) => inputs[flag] !== undefined);
  if (given.length > 1) {
    throw new Error(
      `Pass only one of ${given.map((flag) => `--${flag}`).join(', ')} — each replaces the page.`,
    );
  }

  if (inputs.sql !== undefined) {
    return adHocTablePage({ query: await readValue(inputs.sql, '--sql') });
  }
  if (inputs.expr !== undefined) {
    return adHocTablePage(await readJSON(inputs.expr, '--expr'));
  }
  if (inputs.page === undefined) {
    return null;
  }

  const parsed = await readJSON(inputs.page, '--page');
  // An array parses as an object but is neither a block nor a page definition.
  if (Array.isArray(parsed)) {
    throw new Error(
      '--page must be a JSON object: a block, or a page definition with a `page` key.',
    );
  }
  // A page definition owns a `page` key; an `@block/page` input never does (its
  // keys are `padding`/`title`/`timerange`/`block` or an inlined `@block/…`).
  const record = parsed as Record<string, unknown>;
  if ('page' in record) {
    return {
      page: record.page,
      ...('templates' in record ? { templates: record.templates } : {}),
      ...('routes' in record ? { routes: record.routes } : {}),
    };
  }
  return { page: parsed };
}

/** Reads a flag value from stdin when it is `-`; otherwise returns the value. */
async function readValue(input: string, flag: string): Promise<string> {
  const text = input === '-' ? await readStdin() : input;
  if (text.trim() === '') {
    throw new Error(`${flag} is empty.`);
  }
  return text;
}

/**
 * Read a JSON flag: a value starting with `{`/`[` is inline, `-` reads stdin,
 * anything else is a file path — a filename can never start with `{`, so the
 * sniff is unambiguous and saves a second flag.
 */
async function readJSON(input: string, flag: string): Promise<unknown> {
  const text =
    input === '-' ? await readStdin() : isInlineJSON(input) ? input : await readFile(input, flag);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${flag} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error(`${flag} must be a JSON object.`);
  }
  return parsed;
}

function isInlineJSON(input: string): boolean {
  const trimmed = input.trimStart();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

async function readFile(file: string, flag: string): Promise<string> {
  try {
    return await fsp.readFile(file, 'utf-8');
  } catch (error) {
    throw new Error(`Cannot read ${flag} file "${file}": ${(error as Error).message}`, {
      cause: error,
    });
  }
}
