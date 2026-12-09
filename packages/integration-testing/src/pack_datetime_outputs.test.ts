import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { listPackFrameDirs } from './pack_dirs.ts';

/**
 * A select output that returns `TimeUnix` or `StartTimeUnix` without casting
 * its `DateTime` type. The ClickHouse exporter creates those columns as
 * `DateTime` from 0.157.0 onward, and Arrow encodes `DateTime` as `UInt32`.
 */
const RAW_TIME_OUTPUT = /^(?:(?:min|max|any|anyLast)(?:OrNull)?\()?(?:Start)?TimeUnix\)?$/;

/** Files whose expressions run only inside ClickHouse: views, resources, and workflows. */
const SQL_ONLY_FILE = /\.(?:frame|resources|workflows)\.json$/;

function jsonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return jsonFiles(file);
    }
    return entry.name.endsWith('.json') && !SQL_ONLY_FILE.test(entry.name) ? [file] : [];
  });
}

/** JSON pointers of every `as` entry whose expression matches {@link RAW_TIME_OUTPUT}. */
function rawTimeOutputs(value: unknown, pointer: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => rawTimeOutputs(item, `${pointer}/${index}`));
  }
  if (value === null || typeof value !== 'object') {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => {
    const childPointer = `${pointer}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    if (key === 'as' && child !== null && typeof child === 'object' && !Array.isArray(child)) {
      return Object.entries(child).flatMap(([name, expression]) =>
        typeof expression === 'string' && RAW_TIME_OUTPUT.test(expression)
          ? [`${childPointer}/${name}: ${expression}`]
          : rawTimeOutputs(expression, `${childPointer}/${name}`),
      );
    }
    return rawTimeOutputs(child, childPointer);
  });
}

it('casts TimeUnix query outputs to DateTime64 so Arrow results carry timestamps', () => {
  const found = Object.entries(listPackFrameDirs()).flatMap(([id, dir]) =>
    jsonFiles(dir).flatMap((file) =>
      rawTimeOutputs(JSON.parse(readFileSync(file, 'utf8')), '').map(
        (output) => `${id}/${path.relative(dir, file)}#${output}`,
      ),
    ),
  );

  expect(found).toEqual([]);
});
