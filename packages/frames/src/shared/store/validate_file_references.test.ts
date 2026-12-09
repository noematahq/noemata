import { describe, expect, it } from 'vitest';
import { createMemoryFrameStore, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';

const files: Record<string, FrameFixtureFile> = {
  '@frames/main.frame.json': { view: { tables: { logs: { table: {} } } } },
  '@frames/main.page.json': {
    title: 'main',
    page: {
      '@block/stack': {
        direction: 'column',
        items: [
          { '@block/md': { file: './present.md' } },
          { '@block/md': { file: './absent.md' } },
          { '@block/md': { file: './.local/notes.md' } },
          { '@block/md': { file: '@frames/@pack/absent.md' } },
          { '@block/md': { text: '# Inline' } },
        ],
      },
    },
  },
  '@frames/present.md': '# Present',
  '@frames/prices.arrow': '',
  '@frames/main.workflows.json': {
    workflows: {
      prices: {
        title: 'Prices',
        enabled: true,
        schedule: false,
        execute: {
          steps: [{ '@expr/from_arrow': './prices.arrow' }],
        },
      },
      rates: {
        title: 'Rates',
        enabled: true,
        schedule: false,
        execute: {
          steps: [{ '@expr/from_csv': { file: './absent.csv' } }],
        },
      },
    },
  },
  '@frames/lib.templates.json': {
    templates: {
      expressions: { rates: { reference: { '@expr/from_json': './data/rates.json' } } },
    },
  },
  '@frames/.local/draft.frame.json': { view: { tables: {} } },
  '@frames/.local/draft.page.json': {
    title: 'draft',
    page: { '@block/md': { file: './missing.md' } },
  },
};

describe('missing file references', () => {
  it('reports literal data and Markdown paths that the workspace does not hold', async () => {
    const store = await createMemoryFrameStore(files);
    const result = await store.validateAll();
    expect(serializeDiagnosticsById(result.diagnostics.errors)).toEqual({
      '.local/draft': ['/page/@block~1md References missing file "@frames/.local/missing.md"'],
      '@frames/lib.templates.json': [
        '/templates/expressions/rates/reference/@expr~1from_json References missing file "@frames/data/rates.json"',
      ],
      '@frames/main.workflows.json': [
        '/workflows/rates/execute/steps/0/@expr~1from_csv References missing file "@frames/absent.csv"',
      ],
      main: [
        '/page/@block~1stack/items/1/@block~1md References missing file "@frames/absent.md"',
        '/page/@block~1stack/items/2/@block~1md Shared definition "@frames/main.page.json" references machine-local dependency "@frames/.local/notes.md"',
        '/page/@block~1stack/items/3/@block~1md References missing file "@frames/@pack/absent.md"',
      ],
    });
  });
});
