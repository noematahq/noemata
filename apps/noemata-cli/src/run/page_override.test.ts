import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { overrideSectionKeys } from '@noemata/frames/shared/runner/render_override.ts';
import { readPageOverride } from './page_override.ts';

const NOTHING = { page: undefined, sql: undefined, expr: undefined };

describe('readPageOverride', () => {
  it('is null when no --page was given', async () => {
    expect(await readPageOverride(NOTHING)).toBeNull();
  });

  it('treats a bare block as the page itself', async () => {
    expect(
      await readPageOverride({
        page: '{"@block/text":{"text":"hi"}}',
        sql: undefined,
        expr: undefined,
      }),
    ).toEqual({
      page: { '@block/text': { text: 'hi' } },
    });
  });

  it('treats an @block/page input as the page itself', async () => {
    expect(
      await readPageOverride({
        page: '{"padding":"lg","@block/text":{"text":"hi"}}',
        sql: undefined,
        expr: undefined,
      }),
    ).toEqual({
      page: { padding: 'lg', '@block/text': { text: 'hi' } },
    });
  });

  it('unwraps a page definition and carries its templates', async () => {
    expect(
      await readPageOverride({
        page: '{"page":{"@block/text":{"text":"hi"}},"templates":{"t":{}}}',
        sql: undefined,
        expr: undefined,
      }),
    ).toEqual({ page: { '@block/text': { text: 'hi' } }, templates: { t: {} } });
  });

  it('carries the routes of a page definition, and lists the sections they declare', async () => {
    const routes = { children: { cpu: { title: 'CPU', '@block/text': { text: 'cpu' } } } };
    const override = await readPageOverride({
      ...NOTHING,
      page: JSON.stringify({ page: { '@block/outlet': {} }, routes }),
    });
    expect(override).toEqual({ page: { '@block/outlet': {} }, routes });
    expect([
      [...overrideSectionKeys(override)],
      [...overrideSectionKeys({ page: {} })],
      [...overrideSectionKeys(null)],
    ]).toEqual([['cpu'], [], []]);
  });

  it('reads from a file when the value is not inline JSON', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'page-override-'));
    try {
      const file = path.join(dir, 'draft.json');
      await fs.writeFile(file, '{"@block/text":{"text":"from file"}}', 'utf-8');
      expect(await readPageOverride({ page: file, sql: undefined, expr: undefined })).toEqual({
        page: { '@block/text': { text: 'from file' } },
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('names the file it could not read', async () => {
    await expect(
      readPageOverride({ page: '/nope/missing.json', sql: undefined, expr: undefined }),
    ).rejects.toThrow(/Cannot read --page file "\/nope\/missing.json"/);
  });

  it('rejects malformed JSON', async () => {
    await expect(
      readPageOverride({ page: '{not json', sql: undefined, expr: undefined }),
    ).rejects.toThrow(/--page is not valid JSON/);
  });

  it('wraps --sql in a table over the tagged query, so it composes as a sub-query', async () => {
    // Tagged `{ query }` rather than `@expr/query`: the table then paginates
    // DB-side instead of materialising every row, the same shape a notebook's
    // ```sql fence reduces to.
    expect(await readPageOverride({ ...NOTHING, sql: 'SELECT 1 FROM traces' })).toEqual({
      page: { '@block/table': { id: 'query', from: { query: 'SELECT 1 FROM traces' } } },
    });
  });

  it('wraps --expr in a table over the expression', async () => {
    expect(
      await readPageOverride({ ...NOTHING, expr: '{"@expr/query":{"from":"traces"}}' }),
    ).toEqual({
      page: { '@block/table': { id: 'query', from: { '@expr/query': { from: 'traces' } } } },
    });
  });

  it('takes --sql verbatim — SQL is text, not a path to sniff', async () => {
    const sql = 'SELECT * FROM traces';
    expect(await readPageOverride({ ...NOTHING, sql })).toMatchObject({
      page: { '@block/table': { from: { query: sql } } },
    });
  });

  it('rejects an empty --sql', async () => {
    await expect(readPageOverride({ ...NOTHING, sql: '   ' })).rejects.toThrow(/--sql is empty/);
  });

  it('rejects --expr that is not valid JSON', async () => {
    await expect(readPageOverride({ ...NOTHING, expr: '{not json' })).rejects.toThrow(
      /--expr is not valid JSON/,
    );
  });

  it('refuses more than one of --page / --sql / --expr', async () => {
    await expect(
      readPageOverride({ page: '{}', sql: 'SELECT 1', expr: undefined }),
    ).rejects.toThrow(/Pass only one of --page, --sql/);
  });

  it('rejects a non-object', async () => {
    await expect(
      readPageOverride({ page: '[1,2]', sql: undefined, expr: undefined }),
    ).rejects.toThrow(/must be a JSON object/);
  });
});
