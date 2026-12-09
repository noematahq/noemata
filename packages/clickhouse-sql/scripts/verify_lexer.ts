/**
 * Compares token boundaries and kinds with ClickHouse's `tokenizeQuery`.
 *
 *   node scripts/verify_lexer.ts --corpus corpus/statements.json [--limit N]
 *
 * ClickHouse reports UTF-8 byte offsets; this lexer reports UTF-16 code-unit
 * offsets. The comparison converts between those offset formats.
 */
import { readFileSync } from 'node:fs';
import { CH_TOKEN_NAMES } from '../artifacts/tokens.ts';
import { tokenize } from '../src/shared/lexer.ts';
import {
  BATCH_SOURCE,
  argument,
  batches,
  connectOracle,
  excerpt,
  parallel,
  progress,
} from './oracle.ts';

const corpusPath = argument('corpus', 'corpus/statements.json');
const limit = Number(argument('limit', '0'));
const oracle = await connectOracle();

/** UTF-16 index → UTF-8 byte index, for every position in `sql`. */
function utf16ToUtf8Table(sql: string): Uint32Array {
  const table = new Uint32Array(sql.length + 1);
  let bytes = 0;
  for (let i = 0; i < sql.length; i++) {
    table[i] = bytes;
    const c = sql.charCodeAt(i);
    if (c < 0x80) {
      bytes += 1;
    } else if (c < 0x800) {
      bytes += 2;
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < sql.length) {
      bytes += 4;
      table[i + 1] = bytes;
      i++;
      continue;
    } else {
      bytes += 3;
    }
  }
  table[sql.length] = bytes;
  return table;
}

interface ServerToken {
  begin: number;
  end: number;
  type: string;
}

/** Checks generated token ordinals against ClickHouse's `Enum8` result. */
async function assertOrdinalsMatch(): Promise<void> {
  const response = await fetch(oracle.url, {
    method: 'POST',
    body: "SELECT tokenizeQuery('') FORMAT JSONCompact",
  });
  const meta = (JSON.parse(await response.text()) as { meta: { type: string }[] }).meta[0]!.type;
  const mismatched: string[] = [];
  for (const [, name, ordinal] of meta.matchAll(/'([A-Za-z]+)' = (-?\d+)/g)) {
    if (CH_TOKEN_NAMES[Number(ordinal)] !== name) {
      mismatched.push(
        `${ordinal}: server ${name}, generated ${CH_TOKEN_NAMES[Number(ordinal)] ?? '<none>'}`,
      );
    }
  }
  if (mismatched.length > 0) {
    throw new Error(`token ordinals differ from the server:\n  ${mismatched.join('\n  ')}`);
  }
}

await assertOrdinalsMatch();

const all = JSON.parse(readFileSync(corpusPath, 'utf8')) as string[];
const corpus = limit > 0 ? all.slice(0, limit) : all;

let checked = 0;
let matched = 0;
let skipped = 0;
const failures: { sql: string; detail: string }[] = [];

const work = batches(corpus, 200);
await parallel(
  work,
  6,
  async (batch) => {
    const rows = await oracle.rows<[number, ServerToken[]]>(
      `SELECT i, tokenizeQuery(q) FROM ${BATCH_SOURCE}`,
      batch,
    );
    if (rows === null || rows.length !== batch.length) {
      skipped += batch.length;
      return;
    }
    for (let b = 0; b < batch.length; b++) {
      const sql = batch[b]!;
      const expected = rows[b]![1];
      checked++;
      const actual = tokenize(sql);
      const table = utf16ToUtf8Table(sql);
      const actualCount = actual.count - 1; // `tokenizeQuery` omits EndOfStream.
      let detail = '';
      if (actualCount !== expected.length) {
        detail = `token count ${actualCount} != ${expected.length}`;
      } else {
        for (let i = 0; i < actualCount; i++) {
          const name = CH_TOKEN_NAMES[actual.kinds[i]!]!;
          const start = table[actual.starts[i]!]!;
          const end = table[actual.ends[i]!]!;
          const want = expected[i]!;
          if (name !== want.type || start !== want.begin || end !== want.end) {
            detail = `token ${i}: got ${name}[${start},${end}] want ${want.type}[${want.begin},${want.end}]`;
            break;
          }
        }
      }
      if (detail !== '') {
        if (failures.length < 25) {
          failures.push({ sql, detail });
        }
      } else {
        matched++;
      }
    }
  },
  (done) => progress(`${done}/${work.length} batches — ${matched}/${checked} match`),
);

const pct = checked === 0 ? 0 : (matched / checked) * 100;
process.stdout.write(
  `\nlexer parity  ${matched}/${checked} (${pct.toFixed(4)}%)${skipped > 0 ? ` · ${skipped} skipped (server refused the batch)` : ''}\n`,
);
for (const failure of failures) {
  process.stdout.write(`\n  ${failure.detail}\n    ${excerpt(failure.sql)}\n`);
}
process.exit(failures.length === 0 ? 0 : 1);
