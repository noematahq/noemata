import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { recordEventId } from './record_ids.ts';

describe('record ids', () => {
  test('recordEventId is stable under object key order', () => {
    expect(recordEventId({ a: 1, b: 2 })).toBe(recordEventId({ b: 2, a: 1 }));
  });

  // Regression (ledger, PR 4): schemas import this module, which puts it on
  // the browser bundle path — no file in it may import a Node builtin.
  test('the records module imports no node builtins', async () => {
    const dir = import.meta.dirname;
    const sources = (await readdir(dir)).filter(
      (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const name of sources) {
      const source = await readFile(join(dir, name), 'utf8');
      expect(source, name).not.toMatch(/from 'node:|from "node:/);
    }
  });
});
