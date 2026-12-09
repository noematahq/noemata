import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../../../document/page_document_kind.ts';
import { FrameValidationError } from '../../../store/frame_store_errors.ts';
import { validatePageDefinition } from '../../../store/validate_page_definition.ts';
import { MergedDocument } from '../../../document/merged_document.ts';
import { stepsToPx } from './steps.ts';

/** Returns validation error paths for invalid box dimensions. */
function rejectedPointers(box: Record<string, unknown>): string[] {
  const page = { title: 'T', page: { '@block/box': { ...box, '@block/text': 'x' } } };
  const doc = MergedDocument.fromText(pageDocumentKind, JSON.stringify(page), {
    path: '@frames/t.page.json',
    cached: testInterning.cached,
  });
  try {
    validatePageDefinition(doc, 'page');
    return [];
  } catch (error) {
    if (FrameValidationError.is(error)) {
      return error.issues.map((issue) => issue.pointer ?? '');
    }
    throw error;
  }
}

describe('width and height', () => {
  it('accept the keywords and a whole number of columns or rows', () => {
    expect(rejectedPointers({ width: '60c', height: '24r' })).toEqual([]);
    expect(rejectedPointers({ width: 'fill', height: 'auto' })).toEqual([]);
  });

  it('reject pixels, percentages, and the other axis unit', () => {
    for (const value of [240, '50%', '240px', '1.5c', 'c']) {
      expect(rejectedPointers({ width: value }), `width ${String(value)}`).not.toEqual([]);
    }
    expect(rejectedPointers({ width: '24r' })).not.toEqual([]);
    expect(rejectedPointers({ height: '60c' })).not.toEqual([]);
  });
});

describe('stepsToPx', () => {
  it('converts a row or column count to pixels', () => {
    expect(stepsToPx('24r')).toBe(96);
    expect(stepsToPx('35c')).toBe(140);
  });
});

const execFileAsync = promisify(execFile);

/** Checks whether a Node process can import `module` first. */
async function loadsFirst(module: string): Promise<string> {
  const url = import.meta.resolve(module);
  try {
    await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`],
      {
        cwd: fileURLToPath(new URL('.', import.meta.url)),
      },
    );
    return 'ok';
  } catch (error) {
    return (
      String((error as { stderr?: string }).stderr ?? error)
        .split('\n')
        .find((line) => line.includes('Error')) ?? 'failed'
    );
  }
}

describe('load order', () => {
  // Import constants first to exercise native ESM cycle initialization.
  it.each([
    '@noemata/frames-schema/blocks/nodes/blocks/constants.ts',
    '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts',
  ])('loads %s in a process where it is the first schema module', async (module) => {
    expect(await loadsFirst(module)).toBe('ok');
  });
});
