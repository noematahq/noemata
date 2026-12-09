/**
 * Generates ClickHouse token, keyword, operator, function, and type metadata.
 *
 *   pnpm --filter @noemata/clickhouse-sql generate [--url http://localhost:18123]
 *
 * The script reads the pinned ClickHouse source files and a server running
 * that version. Update `scripts/pin.ts` before regenerating for another
 * ClickHouse version.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectOracle, parallel, progress } from './oracle.ts';
import { CLICKHOUSE_REF } from './pin.ts';

const RAW = `https://raw.githubusercontent.com/ClickHouse/ClickHouse/${CLICKHOUSE_REF}`;
const ARTIFACTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');

async function source(path: string): Promise<string> {
  const response = await fetch(`${RAW}/${path}`);
  if (!response.ok) {
    throw new Error(`fetch ${path}: ${response.status} ${response.statusText}`);
  }
  return response.text();
}

/** Token kinds in `APPLY_FOR_TOKENS` order; the ordinals are positional. */
function parseTokens(lexerHeader: string): string[] {
  const block = /#define APPLY_FOR_TOKENS\(M\)([\s\S]*?)\n\s*enum class TokenType/.exec(
    lexerHeader,
  );
  const names = [
    ...(block ? block[1]! : lexerHeader).matchAll(/\bM\(([A-Za-z][A-Za-z0-9]*)\)/g),
  ].map((m) => m[1]!);
  if (names.length === 0) {
    throw new Error('no tokens found in Lexer.h; the macro shape changed');
  }
  return names;
}

/** Returns ClickHouse keyword phrases and their component words. */
function parseKeywords(commonParsers: string): { phrases: string[]; words: string[] } {
  const phrases = [...commonParsers.matchAll(/MR_MACROS\(\s*[A-Za-z0-9_]+\s*,\s*"([^"]+)"/g)].map(
    (m) => m[1]!.toUpperCase(),
  );
  if (phrases.length === 0) {
    throw new Error('no keywords found in CommonParsers.h; the macro shape changed');
  }
  const words = new Set<string>();
  for (const phrase of phrases) {
    for (const word of phrase.split(/\s+/)) {
      if (/^[A-Z_][A-Z0-9_]*$/.test(word)) {
        words.add(word);
      }
    }
  }
  return { phrases: [...new Set(phrases)].sort(), words: [...words].sort() };
}

interface OperatorEntry {
  match: string;
  keyword: boolean;
  fn: string;
  priority: number;
  arity: number;
  type?: string;
}

/**
 * An operator table out of `ExpressionListParsers.cpp`. A row spells either a
 * literal (`"<="`) or a keyword reference (`Keyword::NOT_IN`, whose text is in
 * `CommonParsers.h`); priority and arity are ClickHouse's own, and `type`
 * names the special handling a few operators need.
 */
function parseOperators(
  cpp: string,
  tableName: string,
  keywordText: Map<string, string>,
): OperatorEntry[] {
  const table = new RegExp(`ParserExpressionImpl::${tableName}\\s*\\{([\\s\\S]*?)\\n\\};`).exec(
    cpp,
  );
  if (!table) {
    throw new Error(`operator table ${tableName} not found; the source shape changed`);
  }
  const row =
    /\{\s*(?:"((?:[^"\\]|\\.)*)"|toStringView\(Keyword::(\w+)\))\s*,\s*Operator\(\s*(?:"([^"]*)"|toString\(toStringView\(Keyword::(\w+)\)\))\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*OperatorType::(\w+)\s*)?\)/g;
  const entries: OperatorEntry[] = [];
  for (const m of table[1]!.matchAll(row)) {
    const [, literal, keywordRef, fnLiteral, fnKeyword, priority, arity, type] = m;
    const match = literal !== undefined ? literal : keywordText.get(keywordRef!);
    if (match === undefined) {
      throw new Error(`operator references unknown Keyword::${keywordRef}`);
    }
    entries.push({
      match: literal !== undefined ? match : match.toUpperCase(),
      keyword: literal === undefined,
      fn: fnLiteral !== undefined ? fnLiteral : (keywordText.get(fnKeyword!) ?? fnKeyword!),
      priority: Number(priority),
      arity: Number(arity),
      ...(type ? { type } : {}),
    });
  }
  if (entries.length === 0) {
    throw new Error(`operator table ${tableName} parsed to nothing`);
  }
  return entries;
}

/**
 * The multi-word type names out of `ParserDataType.cpp`: the SQL standard's
 * `DOUBLE PRECISION` and `NATIONAL CHARACTER VARYING`, and MySQL's `SIGNED` /
 * `UNSIGNED` after an integer type. Only a fixed set of first words takes a
 * suffix, which is what keeps the parser from swallowing an alias.
 */
function parseTypeSuffixes(cpp: string): {
  suffixes: Record<string, string[]>;
  integerTypes: string[];
} {
  const suffixes: Record<string, string[]> = {};
  const branch =
    /(?:if|else if)\s*\(([^)]*?type_name_upper == "[\s\S]*?)\)\s*\{([\s\S]*?)\n {4}\}/g;
  for (const m of cpp.matchAll(branch)) {
    const firsts = [...m[1]!.matchAll(/type_name_upper == "([A-Z0-9]+)"/g)].map((x) => x[1]!);
    const keywords = [...m[2]!.matchAll(/Keyword::([A-Z0-9_]+)/g)].map((x) =>
      x[1]!.replace(/_/g, ' '),
    );
    for (const first of firsts) {
      suffixes[first] = [...new Set([...(suffixes[first] ?? []), ...keywords])];
    }
  }
  const integerBlock = /isIntegerTypeName[\s\S]*?\{([\s\S]*?)\}/.exec(cpp);
  const integerTypes = integerBlock
    ? [...integerBlock[1]!.matchAll(/"([A-Z0-9]+)"/g)].map((x) => x[1]!)
    : [];
  if (Object.keys(suffixes).length === 0 || integerTypes.length === 0) {
    throw new Error('type-name rules not found; ParserDataType.cpp changed shape');
  }
  for (const name of integerTypes) {
    suffixes[name] = [...new Set([...(suffixes[name] ?? []), 'SIGNED', 'UNSIGNED'])];
  }
  return { suffixes, integerTypes };
}

function emit(name: string, body: string): void {
  mkdirSync(ARTIFACTS, { recursive: true });
  const header = `// Generated by scripts/generate_artifacts.ts from ClickHouse ${CLICKHOUSE_REF}.\n// Do not edit by hand — run \`pnpm --filter @noemata/clickhouse-sql generate\`.\n\n`;
  writeFileSync(join(ARTIFACTS, name), header + body);
  process.stdout.write(`  wrote artifacts/${name}\n`);
}

const oracle = await connectOracle();
process.stdout.write(`generating from ClickHouse ${CLICKHOUSE_REF} and ${oracle.url}\n`);

const [lexerHeader, commonParsers, expressionParsers, dataTypeParser] = await Promise.all([
  source('src/Parsers/Lexer.h'),
  source('src/Parsers/CommonParsers.h'),
  source('src/Parsers/ExpressionListParsers.cpp'),
  source('src/Parsers/ParserDataType.cpp'),
]);

/** Maps `Keyword::NOT_IN` to `"NOT IN"` for the operator table. */
const keywordText = new Map<string, string>(
  [...commonParsers.matchAll(/MR_MACROS\(\s*([A-Za-z0-9_]+)\s*,\s*"([^"]+)"/g)].map((m) => [
    m[1]!,
    m[2]!,
  ]),
);

const tokens = parseTokens(lexerHeader);
const { phrases, words } = parseKeywords(commonParsers);

const [functions, dataTypes] = await Promise.all([
  oracle.rows<[string, number, string, number | null]>(
    "SELECT name, is_aggregate, alias_to, deterministic FROM system.functions WHERE origin = 'System' ORDER BY name",
    [],
  ),
  oracle.rows<[string]>('SELECT name FROM system.data_type_families ORDER BY name', []),
]);
if (functions === null || dataTypes === null) {
  throw new Error('the catalogue queries failed');
}

// An alias inherits aggregate-ness from what it aliases: `median` aliases
// `quantile`, so it is an aggregate too.
const aggregateByName = new Map(functions.map(([name, isAggregate]) => [name, isAggregate === 1]));
const isAggregate = (name: string, aliasTo: string): boolean =>
  aggregateByName.get(name) === true || (aliasTo !== '' && aggregateByName.get(aliasTo) === true);
const aggregates = functions
  .filter(([name, , aliasTo]) => isAggregate(name, aliasTo))
  .map(([name]) => name);
const scalars = functions
  .filter(([name, , aliasTo]) => !isAggregate(name, aliasTo))
  .map(([name]) => name);
const typeNames = dataTypes.map(([name]) => name);
// `deterministic` is NULL where ClickHouse does not report it; those count as non-deterministic.
const nondeterministic = functions
  .filter(([name, , aliasTo, deterministic]) => !isAggregate(name, aliasTo) && deterministic !== 1)
  .map(([name]) => name);

// A spelling ClickHouse calls when it appears without parentheses, such as `today`.
const spellings = scalars
  .filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
  .flatMap((name) => [...new Set([name, name.toLowerCase(), name.toUpperCase()])]);
const bare: string[] = [];
await parallel(
  spellings,
  16,
  async (spelling) => {
    if ((await oracle.rows(`SELECT ${spelling} FROM (SELECT 1 AS x)`, [])) !== null) {
      bare.push(spelling);
    }
  },
  (done) => progress(`bare names: ${done}/${spellings.length}`),
);
bare.sort();

emit(
  'tokens.ts',
  `/** ClickHouse's \`TokenType\`, in \`APPLY_FOR_TOKENS\` order. Ordinals are positional. */\nexport const CH_TOKEN_NAMES = ${JSON.stringify(tokens, null, 2)} as const;\n\nexport type CHTokenName = (typeof CH_TOKEN_NAMES)[number];\n\n/** Numeric token kinds, matching ClickHouse's enum ordinals exactly. */\nexport const T = {\n${tokens.map((name, ordinal) => `  ${name}: ${ordinal},`).join('\n')}\n} as const;\n\n/** Tokens above this are errors; \`EndOfStream\` itself is not. */\nexport const T_END_OF_STREAM = ${tokens.indexOf('EndOfStream')};\n`,
);

emit(
  'keywords.ts',
  `/** Every keyword phrase in \`APPLY_FOR_PARSER_KEYWORDS\` (${phrases.length} phrases). */\nexport const KEYWORD_PHRASES: readonly string[] = ${JSON.stringify(phrases)};\n\n/** Every single word appearing in a keyword phrase. */\nexport const KEYWORD_WORDS: readonly string[] = ${JSON.stringify(words)};\n`,
);

const binaryOperators = parseOperators(expressionParsers, 'operators_table', keywordText);
const unaryOperators = parseOperators(expressionParsers, 'unary_operators_table', keywordText);

emit(
  'operators.ts',
  `export interface OperatorEntry {\n  /** Literal spelling, or the uppercased keyword phrase when \`keyword\` is set. */\n  match: string;\n  keyword: boolean;\n  /** The ClickHouse function the operator lowers to. */\n  fn: string;\n  priority: number;\n  arity: number;\n  type?: string;\n}\n\n/** Binary and n-ary operators, in ClickHouse's own match order. */\nexport const BINARY_OPERATORS: readonly OperatorEntry[] = ${JSON.stringify(binaryOperators, null, 1)};\n\n/** Prefix operators. */\nexport const UNARY_OPERATORS: readonly OperatorEntry[] = ${JSON.stringify(unaryOperators, null, 1)};\n`,
);

const { suffixes, integerTypes } = parseTypeSuffixes(dataTypeParser);

emit(
  'type_names.ts',
  `/**\n * Words that may follow a type name, keyed by that type's first word.\n * Extracted from ClickHouse's \`ParserDataType.cpp\`.\n */\nexport const TYPE_NAME_SUFFIXES: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(suffixes, null, 1)};\n\n/** Integer type names, which accept a \`SIGNED\` / \`UNSIGNED\` modifier. */\nexport const INTEGER_TYPE_NAMES: readonly string[] = ${JSON.stringify(integerTypes)};\n`,
);

// The aggregate names have their own artifact, so that a reader of fragments
// classifies a call without loading the other catalogues.
emit(
  'aggregate_functions.ts',
  `/** Aggregate function names (${aggregates.length}), from \`system.functions\`, aliases included. */\nexport const AGGREGATE_FUNCTIONS: readonly string[] = ${JSON.stringify(aggregates)};\n`,
);

emit(
  'catalog.ts',
  `/** Scalar function names (${scalars.length}). */\nexport const SCALAR_FUNCTIONS: readonly string[] = ${JSON.stringify(scalars)};\n\n/**\n * Scalar function names (${nondeterministic.length}) whose \`system.functions.deterministic\` is 0 or\n * NULL: the result can differ for the same arguments.\n */\nexport const NONDETERMINISTIC_FUNCTIONS: readonly string[] = ${JSON.stringify(nondeterministic)};\n\n/** Spellings (${bare.length}) of scalar functions that ClickHouse calls without parentheses. */\nexport const BARE_FUNCTIONS: readonly string[] = ${JSON.stringify(bare)};\n\n/** Data type family names (${typeNames.length}), from \`system.data_type_families\`. */\nexport const DATA_TYPE_FAMILIES: readonly string[] = ${JSON.stringify(typeNames)};\n`,
);

process.stdout.write(
  `done: ${tokens.length} tokens, ${phrases.length} keyword phrases (${words.length} words), ` +
    `${binaryOperators.length} binary + ${unaryOperators.length} unary operators, ` +
    `${aggregates.length} aggregates, ${scalars.length} scalars (${nondeterministic.length} non-deterministic, ` +
    `${bare.length} bare spellings), ${typeNames.length} type families\n`,
);
