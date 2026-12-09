import { describe, expect, it } from 'vitest';
import {
  resolvePackImports,
  summarizeReport,
  type FrameImportFacts,
} from './resolve_pack_imports.ts';

const json = (value: unknown): string => JSON.stringify(value);

/** `d` declares `logs` and derives `errors`; `b` re-exports both. */
const FILES = [
  {
    path: '@frames/d.frame.json',
    text: json({
      view: {
        tables: {
          logs: {
            table: {
              from: 'otel_logs',
              where: "ScopeName != ''",
              with: { Service: 'ServiceName' },
            },
          },
          errors: { table: { from: 'logs', where: "SeverityText = 'ERROR'" } },
        },
      },
    }),
  },
  {
    path: '@frames/b.frame.json',
    text: json({ view: { imports: { d: { tables: ['logs', 'errors'] } }, tables: {} } }),
  },
  {
    path: '@frames/root/index.frame.json',
    text: json({
      settings: { default_timerange: { from: 'now-1h' } },
      view: {
        imports: {
          b: { tables: ['errors'], where: "Env = 'prod'" },
          d: { tables: { recent_logs: { from: 'logs' } } },
        },
        tables: {
          recent: { table: { from: 'recent_logs', where: 'Timestamp > now() - 3600' } },
          parts: { table: { from: 'system.parts' } },
        },
      },
    }),
  },
  {
    path: '@frames/root/index.page.json',
    text: json({
      page: {
        '@block/context': {
          extend: { facts: { '@expr/query': { from: 'errors', select: 'count() AS Errors' } } },
          '@block/column': {
            items: [
              { '@block/stat': { from: 'facts', value: 'Errors' } },
              { '@block/table': { from: { '@expr/get': 'facts.Table' } } },
              { '@block/kv': { from: { '@expr/query': { from: 'otel_other' } } } },
            ],
          },
        },
      },
    }),
  },
  {
    path: '@frames/root/notes.md',
    text: '# Notes\n\n```sql\nSELECT count() FROM errors JOIN other_table USING (Id)\n```\n',
  },
];

function serialize(facts: FrameImportFacts) {
  return {
    imports: facts.imports.map(({ import: name, take, additions, contributes }) => ({
      import: name,
      take,
      additions,
      contributes: contributes.map(({ name: table, from, referenced }) => ({
        name: table,
        from,
        referenced,
      })),
    })),
    scan: {
      files: facts.scan.files,
      dynamic: facts.scan.dynamic.map(({ kind, pointer }) => ({ kind, pointer })),
      unknown: facts.scan.unknown.map(({ name, file, via }) => ({ name, file, via })),
      physical_declarations: facts.scan.physical_declarations,
    },
  };
}

describe('resolvePackImports', () => {
  it('reports what each import contributes and the names the frame references', async () => {
    const report = await resolvePackImports(FILES);
    const root = report.frames.find(({ frame }) => frame === 'root')!;
    expect({
      compiled: report.compiled,
      failed: report.failed,
      frames: report.frames.map(({ frame }) => frame),
      root: serialize(root),
    }).toEqual({
      compiled: 3,
      failed: [],
      frames: ['b', 'root'],
      root: {
        imports: [
          {
            import: 'b',
            take: 'list',
            additions: true,
            contributes: [{ name: 'errors', from: 'errors', referenced: true }],
          },
          {
            import: 'd',
            take: 'map',
            additions: false,
            contributes: [{ name: 'recent_logs', from: 'logs', referenced: true }],
          },
        ],
        scan: {
          files: [
            '@frames/root/index.frame.json',
            '@frames/root/index.page.json',
            '@frames/root/notes.md',
          ],
          dynamic: [
            {
              kind: '@expr/get',
              pointer: '/page/@block~1context/@block~1column/items/1/@block~1table/from',
            },
          ],
          unknown: [
            { name: 'otel_other', file: '@frames/root/index.page.json', via: 'from' },
            { name: 'other_table', file: '@frames/root/notes.md', via: 'sql' },
          ],
          physical_declarations: ['system.parts'],
        },
      },
    });
    expect(summarizeReport(report).split('\n').slice(0, 3)).toEqual([
      'frames: 3 compiled, 2 with imports, 0 failed',
      'imports: 3 (list 2, map 1)',
      'contributed names: 4 (2 referenced, 2 unreferenced)',
    ]);
  });

  it('reports a frame whose view the compiler rejects', async () => {
    const report = await resolvePackImports([
      ...FILES,
      {
        path: '@frames/broken.frame.json',
        text: json({ view: { imports: { d: { tables: ['missing'] } }, tables: {} } }),
      },
    ]);
    expect(
      report.failed.map(({ frame, error }) => ({ frame, kind: error.includes('missing') })),
    ).toEqual([{ frame: 'broken', kind: true }]);
  });
});
