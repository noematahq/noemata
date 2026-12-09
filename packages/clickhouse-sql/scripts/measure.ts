/** Measures parser coverage, throughput, memory, and bundle size.
 *
 *   node --expose-gc scripts/measure.ts [--corpus corpus/select-strict.json] [--sample N]
 *
 * Coverage counts parsed statements. `audit_gaps.ts` lists rejected
 * statements accepted by ClickHouse. Use `--expose-gc` for retained-memory
 * measurements.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { tokenize } from '../src/shared/lexer.ts';
import { SQLParseError } from '../src/shared/parse_error.ts';
import { parse } from '../src/shared/parser.ts';
import { print } from '../src/shared/print.ts';
import { walk } from '../src/shared/traverse.ts';
import { argument } from './oracle.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const corpusPath = argument('corpus', 'corpus/select-strict.json');
const sampleSize = Number(argument('sample', '0'));
const showFailures = Number(argument('failures', '12'));

const all = JSON.parse(readFileSync(corpusPath, 'utf8')) as string[];
const corpus = sampleSize > 0 ? all.slice(0, sampleSize) : all;

// --- coverage ---

interface Failure {
  message: string;
  context: string;
}

let parsedCount = 0;
const failuresByMessage = new Map<string, { count: number; example: Failure }>();
const parsed: string[] = [];

for (const sql of corpus) {
  try {
    parse(sql);
    parsedCount++;
    parsed.push(sql);
  } catch (error) {
    if (!SQLParseError.is(error)) {
      throw error;
    }
    const message = error.message.replace(/ at offset \d+$/, '');
    const bucket = failuresByMessage.get(message);
    if (bucket) {
      bucket.count++;
    } else {
      const { offset } = error;
      const context = `${sql.slice(Math.max(0, offset - 45), offset)}◆${sql.slice(offset, offset + 45)}`;
      failuresByMessage.set(message, {
        count: 1,
        example: { message, context: context.replace(/\s+/g, ' ') },
      });
    }
  }
}

process.stdout.write(
  `coverage      ${parsedCount}/${corpus.length} (${((parsedCount / corpus.length) * 100).toFixed(2)}%) of ${corpusPath}\n`,
);

// --- throughput ---

const bench = parsed.slice(0, 5000);
const totalChars = bench.reduce((sum, sql) => sum + sql.length, 0);

function perStatement(work: () => void, rounds: number): number {
  work();
  const started = process.hrtime.bigint();
  for (let i = 0; i < rounds; i++) {
    work();
  }
  return Number(process.hrtime.bigint() - started) / rounds / bench.length / 1000;
}

const asts = bench.map((sql) => parse(sql));
const tokenizeUs = perStatement(() => bench.forEach((sql) => tokenize(sql)), 3);
const parseUs = perStatement(() => bench.forEach((sql) => parse(sql)), 3);
const printUs = perStatement(() => asts.forEach((ast) => print(ast)), 3);
const walkUs = perStatement(() => asts.forEach((ast) => walk(ast, () => undefined)), 3);
process.stdout.write(
  `throughput    tokenize ${tokenizeUs.toFixed(2)} µs · parse ${parseUs.toFixed(2)} µs · print ${printUs.toFixed(2)} µs · walk ${walkUs.toFixed(2)} µs per statement ` +
    `(${(totalChars / bench.length).toFixed(0)} chars avg, ${(((totalChars / (parseUs * bench.length)) * 1e6) / 1e6).toFixed(1)} MB/s parsed)\n`,
);

let nodes = 0;
for (const ast of asts) {
  walk(ast, () => {
    nodes++;
  });
}
process.stdout.write(`tree          ${(nodes / asts.length).toFixed(1)} nodes per statement\n`);

// --- memory ---

const gc = (globalThis as { gc?: () => void }).gc;
const collect = (): void => {
  if (gc) {
    gc();
    gc();
  }
};
const note = gc ? '' : ' (run with --expose-gc for a real collection)';

collect();
const heapBefore = process.memoryUsage().heapUsed;
for (let round = 0; round < 20; round++) {
  for (const sql of bench) {
    parse(sql);
  }
}
collect();
const heapAfter = process.memoryUsage().heapUsed;
process.stdout.write(
  `retained      ${((heapAfter - heapBefore) / 1e6).toFixed(1)} MB of heap after ${(bench.length * 20).toLocaleString('en-US')} parses whose trees were dropped${note}\n`,
);

collect();
const holdBefore = process.memoryUsage().heapUsed;
const held = bench.map((sql) => parse(sql));
collect();
const holdAfter = process.memoryUsage().heapUsed;
process.stdout.write(
  `held trees    ${((holdAfter - holdBefore) / held.length).toFixed(0)} B per statement, ${((holdAfter - holdBefore) / nodes).toFixed(0)} B per node, over ${held.length} held trees${note}\n`,
);

// --- bundle ---

try {
  const dir = mkdtempSync(join(tmpdir(), 'clickhouse-sql-bundle-'));
  const entry = join(dir, 'entry.ts');
  writeFileSync(
    entry,
    [
      `export { parse, parseExpression } from '${join(ROOT, 'src/shared/parser.ts')}';`,
      `export { print } from '${join(ROOT, 'src/shared/print.ts')}';`,
      `export { tokenize } from '${join(ROOT, 'src/shared/lexer.ts')}';`,
      `export { facts } from '${join(ROOT, 'src/shared/facts.ts')}';`,
      '',
    ].join('\n'),
  );
  const out = join(dir, 'bundle.js');
  execFileSync(
    join(ROOT, '..', '..', 'node_modules', '.bin', 'esbuild'),
    [entry, '--bundle', '--minify', '--format=esm', '--platform=browser', `--outfile=${out}`],
    { stdio: 'pipe' },
  );
  const raw = statSync(out).size;
  const gz = gzipSync(readFileSync(out)).length;
  process.stdout.write(
    `bundle        ${(raw / 1024).toFixed(1)} KB minified · ${(gz / 1024).toFixed(1)} KB gzip (parse, print, tokenize, facts)\n`,
  );
  rmSync(dir, { recursive: true, force: true });
} catch (error) {
  process.stdout.write(`bundle        unavailable (${(error as Error).message.split('\n')[0]})\n`);
}

// --- failures ---

if (failuresByMessage.size > 0) {
  const ranked = [...failuresByMessage.entries()].sort((a, b) => b[1].count - a[1].count);
  process.stdout.write(`\nnot parsed, by cause (${corpus.length - parsedCount} total):\n`);
  for (const [message, { count, example }] of ranked.slice(0, showFailures)) {
    process.stdout.write(
      `  ${String(count).padStart(6)}  ${message}\n          …${example.context}…\n`,
    );
  }
}
