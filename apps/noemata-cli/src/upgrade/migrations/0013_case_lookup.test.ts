import { expect, it } from 'vitest';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { upgradeCaseLookup } from './0013_case_lookup.ts';

const file = (value: unknown, path = '@frames/services/index.page.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });

const page = (text: unknown) => ({ page: { '@block/text': { text } } });

it('converts context-keyed cases to lookups, nested cases included, exactly once', () => {
  const before = file(
    page({
      '@expr/case': {
        mode: {
          a: { '@expr/case': { unit: { Bytes: 'bytes', Rows: 'rows' } } },
          default: 'other',
        },
      },
    }),
  );
  const after = upgradeCaseLookup(before, 15);
  expect(JSON.parse(textContents(after.contents))).toEqual(
    page({
      '@expr/case': {
        lookup: {
          from: { '@expr/get': 'mode' },
          cases: {
            a: {
              '@expr/case': {
                lookup: { from: { '@expr/get': 'unit' }, cases: { Bytes: 'bytes', Rows: 'rows' } },
              },
            },
          },
          default: 'other',
        },
      },
    }),
  );
  expect(upgradeCaseLookup(after, 15)).toEqual(after);
});

it('copies the `false` case, or else the `0` case, to `null`, in expression and block cases', () => {
  const before = file({
    page: {
      '@block/case': { instance_key: { false: { '@block/text': 'overview' } } },
    },
    text: { '@expr/case': { Count: { '0': 'none', '1': 'one', default: 'many' } } },
  });
  expect(JSON.parse(textContents(upgradeCaseLookup(before, 15).contents))).toEqual({
    page: {
      '@block/case': {
        lookup: {
          from: { '@expr/get': 'instance_key' },
          cases: { false: { '@block/text': 'overview' } },
          null: { '@block/text': 'overview' },
        },
      },
    },
    text: {
      '@expr/case': {
        lookup: {
          from: { '@expr/get': 'Count' },
          cases: { '0': 'none', '1': 'one' },
          null: 'none',
          default: 'many',
        },
      },
    },
  });
});

it('leaves out empty cases', () => {
  const before = file(page({ '@expr/case': { mode: { default: 'all' } } }));
  expect(JSON.parse(textContents(upgradeCaseLookup(before, 15).contents))).toEqual(
    page({ '@expr/case': { lookup: { from: { '@expr/get': 'mode' }, default: 'all' } } }),
  );
});

it('keeps current cases and files of later schema versions', () => {
  const when = file(
    page({
      '@expr/case': {
        when: {
          from: { '@expr/get': 'x' },
          branches: [{ is: { null: {} }, then: 'none' }],
        },
      },
    }),
  );
  const later = file(page({ '@expr/case': { status: { ok: 'green' } } }));
  expect({
    when: upgradeCaseLookup(when, 15),
    later: upgradeCaseLookup(later, 16),
  }).toEqual({ when, later });
});

const markdownFile = (path: string, text: string) => withHash({ path, contents: { string: text } });

const fence = (attributes: string, body: string) => `\`\`\`block${attributes}\n${body}\n\`\`\``;

it('converts cases in the block cells of a workflow guide and keeps the other text', () => {
  const guide = (body: string) =>
    `Reads disks.\n\n${fence(' title="Disks"', body)}\n\n**Next steps.** Trim tables.`;
  const before = file(
    {
      workflows: {
        disk_free: {
          title: 'Low disk space',
          guide: guide(JSON.stringify({ '@block/case': { instance_key: { false: 'none' } } })),
        },
      },
    },
    '@frames/services/detectors.workflows.json',
  );
  const after = upgradeCaseLookup(before, 15);
  expect(JSON.parse(textContents(after.contents)).workflows.disk_free.guide).toBe(
    guide(
      JSON.stringify({
        '@block/case': {
          lookup: {
            from: { '@expr/get': 'instance_key' },
            cases: { false: 'none' },
            null: 'none',
          },
        },
      }),
    ),
  );
  expect(upgradeCaseLookup(after, 15)).toEqual(after);
});

it('converts cases in the block cells of @block/md text and Markdown documents, keeping their indentation', () => {
  const cell = (input: string) => fence('', `{\n  "@expr/case": ${input}\n}`);
  const old = cell('{ "mode": { "a": "A" } }');
  const current = cell(
    [
      '{',
      '    "lookup": {',
      '      "from": {',
      '        "@expr/get": "mode"',
      '      },',
      '      "cases": {',
      '        "a": "A"',
      '      }',
      '    }',
      '  }',
    ].join('\n'),
  );
  const md = upgradeCaseLookup(file({ page: { '@block/md': `# Title\n\n${old}\n` } }), 15);
  const document = upgradeCaseLookup(
    markdownFile('@frames/services/notes.md', `Intro.\n\n${old}\n\nOutro.\n`),
    15,
  );
  expect({
    md: JSON.parse(textContents(md.contents)).page['@block/md'],
    document: textContents(document.contents),
  }).toEqual({
    md: `# Title\n\n${current}\n`,
    document: `Intro.\n\n${current}\n\nOutro.\n`,
  });
});

it('keeps block cells in the current form and cells that are not JSON', () => {
  const current = JSON.stringify({
    '@block/case': {
      lookup: { from: { '@expr/get': 'instance_key' }, null: { '@block/text': 'overview' } },
    },
  });
  const text = `${fence(' frame="services/checkout"', current)}\n\n${fence('', '{ "@block/case": ')}\n`;
  const before = markdownFile('@frames/services/notes.md', text);
  expect(upgradeCaseLookup(before, 15)).toBe(before);
});
