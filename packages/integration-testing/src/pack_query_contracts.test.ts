import fsp from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '@noemata/frames/shared/document/page_document_kind.ts';
import { validatePageDefinition } from '@noemata/frames/shared/store/validate_page_definition.ts';
import { PLOT2_CHANNEL_KEYS } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { listPackFrameDirs, INTEGRATIONS_DIR } from './pack_dirs.ts';

type Columns = ReadonlySet<string>;
type Scope = ReadonlyMap<string, Columns>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Output columns that can be resolved without executing SQL or dynamic expressions. */
function sourceColumns(
  source: unknown,
  scope: Scope,
  file: string,
  documents: ReadonlyMap<string, unknown>,
  imports: ReadonlySet<string> = new Set(),
): Columns | null {
  if (typeof source === 'string') {
    return scope.get(source) ?? null;
  }
  if (!isRecord(source)) {
    return null;
  }
  if (typeof source['@expr/get'] === 'string') {
    return scope.get(source['@expr/get']) ?? null;
  }
  const use = source['@expr/use'];
  const reference = typeof use === 'string' ? use : isRecord(use) ? use.ref : undefined;
  if (typeof reference === 'string') {
    const [target, pointer] = reference.split('#');
    const sourceFile = target?.startsWith('.')
      ? path.posix.join(path.posix.dirname(file), target)
      : target || file;
    const key = `${sourceFile}#${pointer}`;
    const document = documents.get(sourceFile);
    const [, kind, name] = pointer?.split('/') ?? [];
    if (
      imports.has(key) ||
      kind !== 'expr' ||
      !name ||
      !isRecord(document) ||
      !isRecord(document.templates) ||
      !isRecord(document.templates.expressions)
    ) {
      return null;
    }
    const template = document.templates.expressions[name];
    return isRecord(template)
      ? sourceColumns(template.reference, scope, sourceFile, documents, new Set([...imports, key]))
      : null;
  }
  const lookup = isRecord(source['@expr/case']) ? source['@expr/case'].lookup : undefined;
  if (isRecord(lookup)) {
    // A case provides the columns that every branch provides.
    const branches = [
      ...(isRecord(lookup.cases) ? Object.values(lookup.cases) : []),
      ...('default' in lookup ? [lookup.default] : []),
    ].map((branch) => sourceColumns(branch, scope, file, documents, imports));
    if (branches.length === 0 || branches.some((columns) => columns === null)) {
      return null;
    }
    const [first, ...rest] = branches as Columns[];
    return new Set([...first].filter((column) => rest.every((columns) => columns.has(column))));
  }
  const entry = Object.entries(source).find(([tag]) =>
    ['query', 'range_query', 'timeseries_query', 'unbound_query'].includes(
      tag.replace('@expr/', ''),
    ),
  );
  if (!entry || !isRecord(entry[1])) {
    return null;
  }
  const [tag, query] = entry;
  const columns = new Set<string>();
  for (const item of Array.isArray(query.select) ? query.select : [query.select]) {
    if (typeof item === 'string' && item !== '*') {
      columns.add(
        typeof query.as === 'string' && item.startsWith(`${query.as}.`)
          ? item.slice(query.as.length + 1)
          : item,
      );
    } else if (isRecord(item) && isRecord(item.as)) {
      Object.keys(item.as).forEach((name) => columns.add(name));
    } else {
      return null;
    }
  }
  if (tag.includes('timeseries_query')) {
    columns.add('_time_bucket');
  }
  return columns;
}

it('resolves expression reference columns across files and stops at cycles', () => {
  const documents = new Map<string, unknown>([
    [
      '@frames/shared/titles.templates.json',
      {
        templates: {
          expressions: {
            titles: { reference: { '@expr/use': './queries.templates.json#/expr/titles' } },
            cycle: { reference: { '@expr/use': '#/expr/cycle' } },
          },
        },
      },
    ],
    [
      '@frames/shared/queries.templates.json',
      {
        templates: {
          expressions: {
            titles: {
              reference: {
                '@expr/query': { from: 'titles', as: 't', select: ['t.SessionId', 'Title'] },
              },
            },
          },
        },
      },
    ],
  ]);
  const columns = (name: string) => {
    const result = sourceColumns(
      { '@expr/use': `./shared/titles.templates.json#/expr/${name}` },
      new Map(),
      '@frames/home.page.json',
      documents,
    );
    return result === null ? null : [...result].sort();
  };
  expect({ titles: columns('titles'), cycle: columns('cycle') }).toEqual({
    titles: ['SessionId', 'Title'],
    cycle: null,
  });
});

it('resolves the columns that every branch of a case provides', () => {
  const branch = (select: string[]) => ({ '@expr/query': { from: 'plans', select } });
  const columns = (cases: Record<string, unknown>, fallback?: unknown) => {
    const result = sourceColumns(
      {
        '@expr/case': {
          lookup: { from: 'flag', cases, ...(fallback !== undefined && { default: fallback }) },
        },
      },
      new Map(),
      '@frames/home.page.json',
      new Map(),
    );
    return result === null ? null : [...result].sort();
  };
  expect({
    shared: columns({ true: branch(['Plan', 'CpuTime']) }, branch(['Plan', 'CpuTime', 'Extra'])),
    unresolved: columns({ true: branch(['Plan']) }, { '@expr/literal': [] }),
  }).toEqual({ shared: ['CpuTime', 'Plan'], unresolved: null });
});

it('preserves projected columns across imported blocks, contexts, and deferred joins', async () => {
  const directories = {
    ...listPackFrameDirs(),
    '+': path.join(INTEGRATIONS_DIR, 'core', '+'),
  };
  const files = (
    await Promise.all(
      Object.entries(directories).map(async ([pack, directory]) => {
        const entries = await fsp.readdir(directory, { recursive: true, withFileTypes: true });
        return Promise.all(
          entries
            .filter((entry) => entry.isFile() && /\.(page|templates)\.json$/.test(entry.name))
            .map(async (entry) => {
              const file = `@frames/${pack === '+' ? '+' : `@${pack.replace(/^@/, '')}`}/${path.relative(directory, path.join(entry.parentPath, entry.name))}`;
              const text = await fsp.readFile(path.join(entry.parentPath, entry.name), 'utf8');
              if (entry.name.endsWith('.page.json')) {
                validatePageDefinition(
                  MergedDocument.fromText(pageDocumentKind, text, {
                    path: file,
                    cached: testInterning.cached,
                  }),
                  'page',
                );
              }
              return { file, value: JSON.parse(text) as unknown };
            }),
        );
      }),
    )
  ).flat();
  const documents = new Map(files.map(({ file, value }) => [file, value]));
  const findings = new Set<string>();
  let checked = 0;

  function requireColumn(columns: Columns, column: unknown, location: string): void {
    if (typeof column !== 'string' || !/^[A-Za-z_]\w*$/.test(column)) {
      return;
    }
    checked += 1;
    if (!columns.has(column)) {
      findings.add(`${location}: ${column} is absent from [${[...columns].join(', ')}]`);
    }
  }

  function walk(
    value: unknown,
    scope: Scope,
    file: string,
    location: string,
    imports: ReadonlySet<string>,
  ): void {
    if (Array.isArray(value)) {
      value.forEach((child, index) => walk(child, scope, file, `${location}/${index}`, imports));
      return;
    }
    if (!isRecord(value)) {
      return;
    }
    let current = scope;
    const context = value['@block/context'];
    if (isRecord(context) && isRecord(context.extend)) {
      const extended = new Map(scope);
      for (let pass = 0; pass < Object.keys(context.extend).length; pass += 1) {
        for (const [name, producer] of Object.entries(context.extend)) {
          const columns = sourceColumns(producer, extended, file, documents);
          if (columns) {
            extended.set(name, columns);
          }
        }
      }
      current = extended;
    }
    const reference = value['@block/use'];
    if (typeof reference === 'string' && !imports.has(reference)) {
      const [target, pointer] = reference.split('#');
      const sourceFile = target || file;
      const document = documents.get(sourceFile);
      const [, kind, name] = pointer?.split('/') ?? [];
      if (
        isRecord(document) &&
        kind === 'block' &&
        name &&
        isRecord(document.templates) &&
        isRecord(document.templates.blocks)
      ) {
        const template = document.templates.blocks[name];
        if (isRecord(template)) {
          walk(
            template.reference,
            current,
            sourceFile,
            `${sourceFile}#/block/${name}`,
            new Set([...imports, reference]),
          );
        }
      }
    }
    for (const tag of ['@block/stat', '@block/kv', '@block/table']) {
      const block = value[tag];
      if (!isRecord(block)) {
        continue;
      }
      const columns = sourceColumns(block.from, current, file, documents);
      if (!columns) {
        continue;
      }
      const available = new Set(columns);
      if (isRecord(block.defer)) {
        for (const [name, deferred] of Object.entries(block.defer)) {
          if (!isRecord(deferred)) {
            continue;
          }
          const keys =
            typeof deferred.on === 'string'
              ? [[deferred.on, deferred.on]]
              : isRecord(deferred.on)
                ? Object.entries(deferred.on)
                : [];
          const right = sourceColumns(deferred.from, current, file, documents);
          for (const [leftKey, rightKey] of keys) {
            requireColumn(columns, leftKey, `${location}/${tag}/defer/${name}/on/left`);
            if (right) {
              requireColumn(right, rightKey, `${location}/${tag}/defer/${name}/on/right`);
            }
          }
          if (right) {
            const rightKeys = new Set(keys.map(([, key]) => key));
            for (const column of right) {
              if (available.has(column) && !rightKeys.has(column)) {
                findings.add(
                  `${location}/${tag}/defer/${name}: ${column} collides with a host column`,
                );
              }
              available.add(column);
            }
          }
        }
      }
      if (tag === '@block/stat') {
        requireColumn(available, block.value, `${location}/${tag}/value`);
      } else if (Array.isArray(block.columns)) {
        for (const column of block.columns) {
          if (isRecord(column)) {
            requireColumn(available, column.value, `${location}/${tag}/columns`);
          }
        }
      }
    }
    const columns = sourceColumns(value.from, current, file, documents);
    if (columns && location.includes('@block/plot')) {
      for (const channel of PLOT2_CHANNEL_KEYS) {
        requireColumn(columns, value[channel], `${location}/${channel}`);
      }
    }
    for (const [key, child] of Object.entries(value)) {
      walk(child, current, file, `${location}/${key}`, imports);
    }
  }
  for (const { file, value } of files) {
    if (file.endsWith('.page.json')) {
      walk(value, new Map(), file, file, new Set());
    }
  }
  expect([...findings].sort()).toEqual([]);
  expect(checked).toBeGreaterThan(100);
});
