/** Lists statements rejected by the parser and accepted by ClickHouse.
 *
 *   node scripts/audit_gaps.ts --corpus corpus/select-strict.json [--groups N]
 */
import { readFileSync } from 'node:fs';
import { SQLParseError } from '../src/shared/parse_error.ts';
import { parse } from '../src/shared/parser.ts';
import { BATCH_SOURCE, argument, batches, connectOracle, parallel, progress } from './oracle.ts';

const corpusPath = argument('corpus', 'corpus/select-strict.json');
const groups = Number(argument('groups', '12'));
const oracle = await connectOracle();
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as string[];

interface Failure {
  sql: string;
  message: string;
  offset: number;
}

const failures: Failure[] = [];
for (const sql of corpus) {
  try {
    parse(sql);
  } catch (error) {
    if (SQLParseError.is(error)) {
      failures.push({
        sql,
        message: error.message.replace(/ at offset \d+$/, ''),
        offset: error.offset,
      });
    } else {
      throw error;
    }
  }
}

const real: Failure[] = [];
let rejectedByServer = 0;
const work = batches(failures, 150);
await parallel(
  work,
  4,
  async (batch) => {
    const rows = await oracle.rows<[number, number]>(
      `SELECT i, isNotNull(formatQueryOrNull(q)) FROM ${BATCH_SOURCE}`,
      batch.map((failure) => failure.sql),
    );
    if (rows === null) {
      return;
    }
    rows.forEach(([, ok], index) => {
      if (ok === 1) {
        real.push(batch[index]!);
      } else {
        rejectedByServer++;
      }
    });
  },
  (done) => progress(`${done}/${work.length} batches adjudicated`),
);

process.stdout.write(
  `\n${failures.length} rejected · ${real.length} are real gaps · ${rejectedByServer} ClickHouse rejects too\n`,
);

const byMessage = new Map<string, Failure[]>();
for (const failure of real) {
  const bucket = byMessage.get(failure.message);
  if (bucket) {
    bucket.push(failure);
  } else {
    byMessage.set(failure.message, [failure]);
  }
}

for (const [message, bucket] of [...byMessage.entries()]
  .sort((a, b) => b[1].length - a[1].length)
  .slice(0, groups)) {
  process.stdout.write(`\n${String(bucket.length).padStart(5)}  ${message}\n`);
  const seen = new Set<string>();
  for (const failure of bucket) {
    const context =
      `${failure.sql.slice(Math.max(0, failure.offset - 50), failure.offset)}◆` +
      failure.sql.slice(failure.offset, failure.offset + 40);
    const key = context.slice(42, 74);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    process.stdout.write(`         …${context.replace(/\s+/g, ' ')}…\n`);
    if (seen.size >= 4) {
      break;
    }
  }
}
