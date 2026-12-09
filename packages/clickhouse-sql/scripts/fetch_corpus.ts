/**
 * Fetches ClickHouse's test suite at the pinned tag and splits it for the
 * parser gates. Generated corpus files are gitignored except for committed
 * fixtures.
 *
 *   pnpm --filter @noemata/clickhouse-sql corpus              # clone, then split
 *   pnpm --filter @noemata/clickhouse-sql corpus --source <dir>  # split an existing checkout
 *
 * The script stores a sparse clone of `tests/queries/0_stateless` under
 * `corpus/clickhouse` and reuses it on later runs.
 *
 * Produces:
 *   corpus/statements.json   every statement of any kind — the lexer's stress test
 *   corpus/select.json       SELECT statements, including those embedding another kind
 *   corpus/select-strict.json  SELECT statements alone — the parser's target
 *
 * The lexer splits statements on semicolons outside strings and comments.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { T } from '../artifacts/tokens.ts';
import { isSignificant, tokenize } from '../src/shared/lexer.ts';
import { argument } from './oracle.ts';
import { CLICKHOUSE_REF } from './pin.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS = join(ROOT, 'corpus');
const TESTS = 'tests/queries/0_stateless';

function checkout(): string {
  const given = argument('source', '');
  if (given !== '') {
    return given;
  }
  const dir = join(CORPUS, 'clickhouse');
  if (existsSync(join(dir, TESTS))) {
    process.stdout.write(`  using the checkout at ${dir}\n`);
    return dir;
  }
  process.stdout.write(`  cloning ClickHouse ${CLICKHOUSE_REF} (${TESTS} only) into ${dir}\n`);
  mkdirSync(CORPUS, { recursive: true });
  execFileSync(
    'git',
    [
      'clone',
      '--depth',
      '1',
      '--filter=blob:none',
      '--sparse',
      '--branch',
      CLICKHOUSE_REF,
      'https://github.com/ClickHouse/ClickHouse.git',
      dir,
    ],
    { stdio: 'inherit' },
  );
  execFileSync('git', ['sparse-checkout', 'set', TESTS], { cwd: dir, stdio: 'inherit' });
  return dir;
}

/** Split a file into statements on top-level semicolons, dropping comments. */
function splitStatements(text: string): string[] {
  const stream = tokenize(text);
  const statements: string[] = [];
  let from = -1;
  let to = -1;
  for (let i = 0; i < stream.count; i++) {
    const kind = stream.kinds[i]!;
    if (kind === T.Semicolon || kind === T.EndOfStream) {
      if (from >= 0 && to > from) {
        statements.push(text.slice(from, to));
      }
      from = -1;
      to = -1;
      continue;
    }
    if (!isSignificant(kind)) {
      continue;
    }
    if (from < 0) {
      from = stream.starts[i]!;
    }
    to = stream.ends[i]!;
  }
  return statements;
}

function sqlFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      sqlFiles(path, out);
    } else if (entry.endsWith('.sql')) {
      out.push(path);
    }
  }
}

const source = join(checkout(), TESTS);
const files: string[] = [];
sqlFiles(source, files);

const statements = new Set<string>();
for (const file of files) {
  for (const statement of splitStatements(readFileSync(file, 'utf8'))) {
    // The suite templates shell and Python variables into some files; those
    // are not ClickHouse SQL.
    if (statement.includes('${') || statement.includes('{{') || statement.length > 20_000) {
      continue;
    }
    statements.add(statement);
  }
}

const all = [...statements];
const selects = all.filter((s) =>
  /^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*(SELECT|WITH)\b/i.test(s),
);

/**
 * Statements embedding a statement of another kind — most often an `EXPLAIN`
 * inside a subquery — start with `SELECT` but are not what the parser targets.
 */
const EMBEDDED_OTHER_KIND =
  /\b(EXPLAIN|INSERT\s+INTO|CREATE\s+(TABLE|VIEW|DATABASE|DICTIONARY|FUNCTION)|ALTER\s+TABLE|DROP\s+(TABLE|VIEW|DATABASE)|DESCRIBE|SHOW\s+(TABLES|DATABASES|CREATE)|SYSTEM\s+\w|OPTIMIZE\s+TABLE|TRUNCATE\s+TABLE|SET\s+\w+\s*=|KILL\s+QUERY|WATCH\s)\b/i;
const strict = selects.filter((s) => !EMBEDDED_OTHER_KIND.test(s));

mkdirSync(CORPUS, { recursive: true });
writeFileSync(join(CORPUS, 'statements.json'), JSON.stringify(all));
writeFileSync(join(CORPUS, 'select.json'), JSON.stringify(selects));
writeFileSync(join(CORPUS, 'select-strict.json'), JSON.stringify(strict));

process.stdout.write(
  `corpus: ${files.length} files → ${all.length} statements, ${selects.length} SELECT, ` +
    `${strict.length} pure SELECT → ${CORPUS}\n`,
);
