import fsp from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '@noemata/frames/shared/document/page_document_kind.ts';
import { validatePageDefinition } from '@noemata/frames/shared/store/validate_page_definition.ts';
import { PLOT2_CHANNEL_KEYS } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { INTEGRATIONS_DIR, listPackFrameDirs } from './pack_dirs.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Explicit output names of a structured query; dynamic and star projections need runtime validation. */
function queryColumns(source: unknown): Set<string> | null {
  if (!isRecord(source)) {
    return null;
  }
  const entry = Object.entries(source).find(([tag]) =>
    ['query', 'range_query', 'timeseries_query', 'unbound_query'].includes(
      tag.replace('@expr/', ''),
    ),
  );
  if (entry === undefined || !isRecord(entry[1]) || entry[1].select === undefined) {
    return null;
  }
  const [tag, query] = entry;
  const select = Array.isArray(query.select) ? query.select : [query.select];
  const names = new Set<string>();
  for (const item of select) {
    if (typeof item === 'string' && item !== '*') {
      names.add(item);
    } else if (isRecord(item) && isRecord(item.as)) {
      for (const name of Object.keys(item.as)) {
        names.add(name);
      }
    } else {
      return null;
    }
  }
  if (tag.includes('timeseries_query')) {
    names.add('_time_bucket');
  }
  const dimensions = Array.isArray(query.group_by) ? query.group_by : [query.group_by];
  for (const dimension of dimensions) {
    if (typeof dimension === 'string') {
      names.add(dimension);
    }
  }
  return names;
}

/** Literal column references in a channel; expressions and constants are validated by the renderer. */
function channelColumns(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(channelColumns);
  }
  if (isRecord(value) && typeof value.identifier === 'string') {
    return [value.identifier];
  }
  if (isRecord(value) && typeof value.sql === 'string') {
    return [value.sql];
  }
  return [];
}

it('projects every literal plot channel from its explicit structured query', async () => {
  const directories = {
    ...listPackFrameDirs(),
    core_routes: path.join(INTEGRATIONS_DIR, 'core', '+'),
  };
  const paths = (
    await Promise.all(
      Object.entries(directories).map(async ([pack, directory]) => {
        const entries = await fsp.readdir(directory, { recursive: true, withFileTypes: true });
        return entries
          .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
          .map((entry) => {
            const file = path.join(entry.parentPath, entry.name);
            // Relative refs in a page resolve against its workspace path.
            return { file, workspacePath: `@frames/${pack}/${path.relative(directory, file)}` };
          });
      }),
    )
  ).flat();
  const files = await Promise.all(
    paths.map(async ({ file, workspacePath }) => {
      const text = await fsp.readFile(file, 'utf8');
      if (file.endsWith('.page.json')) {
        validatePageDefinition(
          MergedDocument.fromText(pageDocumentKind, text, {
            path: workspacePath,
            cached: testInterning.cached,
          }),
          'page',
        );
      }
      return { file, value: JSON.parse(text) as unknown };
    }),
  );
  const findings: string[] = [];
  let checked = 0;

  function inspectMarks(value: unknown, location: string): void {
    if (Array.isArray(value)) {
      value.forEach((child, index) => inspectMarks(child, `${location}/${index}`));
      return;
    }
    if (!isRecord(value)) {
      return;
    }
    const columns = queryColumns(value.from);
    if (columns !== null) {
      for (const channel of PLOT2_CHANNEL_KEYS) {
        for (const name of channelColumns(value[channel])) {
          checked += 1;
          if (!columns.has(name)) {
            findings.push(
              `${location}/${channel}: ${name} is absent from [${[...columns].join(', ')}]`,
            );
          }
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      inspectMarks(child, `${location}/${key}`);
    }
  }

  function walk(value: unknown, location: string): void {
    if (Array.isArray(value)) {
      value.forEach((child, index) => walk(child, `${location}/${index}`));
    } else if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (key === '@block/plot') {
          inspectMarks(child, `${location}/${key}`);
        }
        walk(child, `${location}/${key}`);
      }
    }
  }

  for (const { file, value } of files) {
    walk(value, path.relative(INTEGRATIONS_DIR, file));
  }
  expect(findings).toEqual([]);
  expect(checked).toBeGreaterThan(0);
});

it('binds collector pipeline drawer queries to projected row fields or explicit context', async () => {
  const file = path.join(INTEGRATIONS_DIR, 'otel_collector/frames/tabs/pipeline.templates.json');
  const value: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
  const findings: string[] = [];
  let checked = 0;

  function inspectTable(table: Record<string, unknown>, location: string): void {
    const columns = queryColumns(table.from);
    const click = isRecord(table.row_trigger) ? table.row_trigger.click : undefined;
    if (columns === null || click === undefined) {
      return;
    }
    const parameters: string[] = [];
    function inspect(value: unknown): void {
      if (Array.isArray(value)) {
        value.forEach(inspect);
      } else if (isRecord(value)) {
        for (const key of ['extend', 'parameters']) {
          if (isRecord(value[key])) {
            Object.keys(value[key]).forEach((name) => columns!.add(name));
          }
        }
        if (typeof value.where === 'string') {
          parameters.push(
            ...[...value.where.matchAll(/\{([A-Za-z_]\w*):/g)].map((match) => match[1]!),
          );
        }
        Object.values(value).forEach(inspect);
      }
    }
    inspect(click);
    for (const parameter of parameters) {
      checked += 1;
      if (!columns.has(parameter)) {
        findings.push(
          `${location}/row_trigger/click: ${parameter} is absent from the row and drawer context`,
        );
      }
    }
  }

  function walk(value: unknown, location: string): void {
    if (Array.isArray(value)) {
      value.forEach((child, index) => walk(child, `${location}/${index}`));
    } else if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (key === '@block/table' && isRecord(child)) {
          inspectTable(child, `${location}/${key}`);
        }
        walk(child, `${location}/${key}`);
      }
    }
  }
  walk(value, 'pipeline.templates.json');
  expect(findings).toEqual([]);
  expect(checked).toBeGreaterThan(0);
});
