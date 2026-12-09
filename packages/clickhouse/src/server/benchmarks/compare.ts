import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertComparable, summarize, type Sample } from './report.ts';

const paths = process.argv.slice(2);
assert(
  paths.length === 1 || paths.length === 2,
  'Pass one results JSONL file, or baseline and candidate files',
);
const read = (path: string): Sample[] =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Sample);
const first = read(paths[0]!);
if (paths.length === 1) {
  process.stdout.write(`${JSON.stringify(summarize(first), null, 2)}\n`);
} else {
  const second = read(paths[1]!);
  assertComparable(first, second);
  const base = summarize(first);
  const candidate = summarize(second);
  const rows = Object.entries(base).map(([name, before]) => {
    const after = candidate[name]!;
    const percent = (a: number, b: number) => (a === 0 ? null : 100 * (b / a - 1));
    return {
      name,
      before,
      after,
      cpuPercent: percent(before.cpuMs, after.cpuMs),
      allocationPercent:
        before.allocatedBytes === null || after.allocatedBytes === null
          ? null
          : percent(before.allocatedBytes, after.allocatedBytes),
    };
  });
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
}
