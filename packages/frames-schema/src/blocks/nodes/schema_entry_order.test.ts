import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const execFileAsync = promisify(execFile);

/**
 * Entry points into the cyclic block, expression, and slot schema graph.
 * Each import runs in a child process with a fresh module registry so that
 * prior imports cannot hide initialization errors.
 */
const ENTRY_POINTS = [
  '@noemata/frames-schema/blocks/nodes/expressible.ts',
  '@noemata/frames-schema/blocks/nodes/expressions/index.ts',
  '@noemata/frames-schema/blocks/nodes/blocks/index.ts',
  '@noemata/frames-schema/blocks/nodes/blocks/waffle/waffle_schema.ts',
  '@noemata/frames-schema/blocks/nodes/blocks/workflows/workflows_schema.ts',
];

describe('schema module entry order', () => {
  test.for(ENTRY_POINTS)('%s initialises as the entry module', async (entry) => {
    const url = new URL(import.meta.resolve(entry));
    await expect(
      execFileAsync(process.execPath, [
        '--input-type=module',
        '-e',
        `await import(${JSON.stringify(fileURLToPath(url))})`,
      ]),
    ).resolves.toMatchObject({ stderr: '' });
  });
});
