/**
 * Checks that ClickHouse parses each printed statement to the same AST as its
 * source statement.
 *
 *   node scripts/verify_roundtrip.ts --corpus corpus/select-strict.json [--sample N] [--show N]
 *
 * `print` prints a statement from the fragment that its parse is encoded into.
 * The script compares `parseQueryToJSON(formatQuery(x))` for both statements.
 * This comparison includes clause attachment, precedence, join sides, alias
 * binding, and literal values.
 *
 * `--freeze <path> --freeze-stride <k>` records every `k`th verified pair as a
 * fixture the unit suite replays without a server. Verify fixture pairs again
 * against ClickHouse before refreezing them after a parser or printer change.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { SQLParseError } from '../src/shared/parse_error.ts';
import { parse } from '../src/shared/parser.ts';
import { print } from '../src/shared/print.ts';
import {
  BATCH_SOURCE,
  argument,
  batches,
  connectOracle,
  excerpt,
  parallel,
  progress,
} from './oracle.ts';

const corpusPath = argument('corpus', 'corpus/select-strict.json');
const sampleSize = Number(argument('sample', '0'));
const shown = Number(argument('show', '12'));
const freezePath = argument('freeze', '');
const freezeStride = Number(argument('freeze-stride', '150'));
const dumpPath = argument('dump', '');

const oracle = await connectOracle();
const all = JSON.parse(readFileSync(corpusPath, 'utf8')) as string[];
const corpus = sampleSize > 0 ? all.slice(0, sampleSize) : all;

const COMPARE = `
SELECT i, parseQueryToJSON(formatQuery(pairs[i][1])) = parseQueryToJSON(formatQuery(pairs[i][2])) AS same
FROM (
  SELECT JSONExtract(base64Decode({b:String}), 'Array(Array(String))') AS pairs,
         arrayJoin(arrayEnumerate(pairs)) AS i
)
ORDER BY i`;

type Pair = readonly [original: string, printed: string];

/** Compares a batch, retrying failed batches in smaller groups. */
async function compare(pairs: readonly Pair[]): Promise<(boolean | null)[]> {
  const rows = await oracle.rows<[number, number]>(COMPARE, pairs);
  if (rows !== null && rows.length === pairs.length) {
    return rows.map(([, same]) => same === 1);
  }
  if (pairs.length === 1) {
    // One side is unreadable. The original being unreadable is corpus noise;
    // the printed one being unreadable is a printer defect.
    const readable = await oracle.rows<[number, number]>(
      `SELECT i, isNotNull(formatQueryOrNull(q)) FROM ${BATCH_SOURCE}`,
      [pairs[0]![0], pairs[0]![1]],
    );
    if (readable === null || readable.length !== 2 || readable[0]![1] !== 1) {
      return [null];
    }
    return [false];
  }
  const half = Math.floor(pairs.length / 2);
  const [left, right] = await Promise.all([
    compare(pairs.slice(0, half)),
    compare(pairs.slice(half)),
  ]);
  return [...left, ...right];
}

const pairs: Pair[] = [];
let rejected = 0;
for (const sql of corpus) {
  try {
    pairs.push([sql, print(parse(sql))]);
  } catch (error) {
    if (!SQLParseError.is(error)) {
      throw new Error(`internal error on ${excerpt(sql)}`, { cause: error });
    }
    rejected++;
  }
}

let identical = 0;
let unreadable = 0;
const differences: { original: string; printed: string }[] = [];
const frozen: { original: string; printed: string }[] = [];

const work = batches(pairs, 200);
await parallel(
  work,
  6,
  async (batch) => {
    const verdicts = await compare(batch);
    for (let i = 0; i < batch.length; i++) {
      const [original, printed] = batch[i]!;
      const verdict = verdicts[i];
      if (verdict === null) {
        unreadable++;
      } else if (verdict) {
        if (freezePath !== '' && identical % freezeStride === 0) {
          frozen.push({ original, printed });
        }
        identical++;
      } else {
        differences.push({ original, printed });
      }
    }
  },
  (done) => progress(`${done}/${work.length} batches compared`),
);

const compared = identical + differences.length;
const pct = compared === 0 ? '0' : ((identical / compared) * 100).toFixed(4);
process.stdout.write(
  `\nround trip    ${identical}/${compared} identical (${pct}%) · ${rejected} not parsed · ${unreadable} not readable by ClickHouse\n`,
);

/** Where the two serialised ASTs first diverge, with context either side. */
async function divergence(original: string, printed: string): Promise<string> {
  const rows = await oracle.rows<[number, string]>(
    `SELECT i, parseQueryToJSON(formatQuery(q)) FROM (SELECT arrayJoin(arrayEnumerate(qs)) AS i, qs[i] AS q FROM (SELECT JSONExtract(base64Decode({b:String}), 'Array(String)') AS qs)) ORDER BY i`,
    [original, printed],
  );
  if (rows === null || rows.length !== 2) {
    return 'ClickHouse could not read one side';
  }
  const [left, right] = [rows[0]![1], rows[1]![1]];
  let at = 0;
  while (at < left.length && at < right.length && left[at] === right[at]) {
    at++;
  }
  const from = Math.max(0, at - 60);
  return `at ${at}\n      ast  …${left.slice(from, at + 90)}\n      out  …${right.slice(from, at + 90)}`;
}

if (freezePath !== '') {
  writeFileSync(freezePath, `${JSON.stringify(frozen, null, 2)}\n`);
  process.stdout.write(`  froze ${frozen.length} verified pairs to ${freezePath}\n`);
}
if (dumpPath !== '') {
  writeFileSync(dumpPath, JSON.stringify(differences, null, 2));
  process.stdout.write(`  wrote ${differences.length} differences to ${dumpPath}\n`);
}
for (const difference of differences.slice(0, shown)) {
  process.stdout.write(
    `\n  in  ${excerpt(difference.original, 220)}\n  out ${excerpt(difference.printed, 220)}\n`,
  );
  process.stdout.write(`  ${await divergence(difference.original, difference.printed)}\n`);
}
process.exit(differences.length === 0 ? 0 : 1);
