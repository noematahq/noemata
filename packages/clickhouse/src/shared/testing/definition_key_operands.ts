import { ClickHouseError } from '@clickhouse/client';
import { afterAll, beforeAll } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ClickHouseClientLike } from '../db/clickhouse_client_like.ts';
import { createTestClient } from './test_client.ts';

/** Describes a typed column or an SQL literal used as an operand. */
export type Operand =
  { label: string; type: string; values: readonly string[] } | { label: string; literal: string };

/** Stores query rows or the ClickHouse error code and name. */
export type Outcome = { rows: string } | { error: string; name: string | undefined };

/** Classifies the results of two expression evaluations. */
type Difference = 'alike' | 'rows differ' | 'one throws' | 'errors differ';

/** Builds one expression from the SQL references of its operands. */
type Form = (references: string[]) => string;

const SCALARS: readonly [string, readonly string[]][] = [
  ['UInt8', ['0', '1', '255']],
  ['UInt64', ['0', '1', '18446744073709551615']],
  [
    'UInt256',
    ['0', '1', '115792089237316195423570985008687907853269984665640564039457584007913129639935'],
  ],
  ['Int8', ['0', '-1', '-128', '127']],
  ['Int32', ['0', '-1', '-2147483648', '2147483647']],
  ['Int64', ['0', '-1', '-9223372036854775808', '9223372036854775807']],
  ['Int128', ['0', '-1', '-170141183460469231731687303715884105728']],
  ['Float32', ['0', '-0.', 'nan', 'inf', '-inf', '0.1', '3.4e38']],
  ['Float64', ['0', '-0.', 'nan', 'inf', '-inf', '0.1', '1e308', '16777217']],
  ['Decimal(9, 2)', ['0', '-1.5', '9999999.99', '0.1']],
  ['Decimal(38, 10)', ['0', '0.1', '-9999999999999999999999999999.9999999999']],
  ['Date', ["'1970-01-01'", "'2024-01-31'", "'2149-06-06'"]],
  ['Date32', ["'1900-01-01'", "'2024-01-31'", "'2299-12-31'"]],
  ['DateTime', ["'1970-01-01 00:00:00'", "'2024-01-31 12:00:00'", "'2106-02-07 06:28:15'"]],
  ["DateTime('Asia/Kolkata')", ["'1970-01-01 05:30:00'", "'2024-01-31 12:00:00'"]],
  ['DateTime64(3)', ["'1970-01-01 00:00:00.000'", "'2024-01-31 12:00:00.123'"]],
  ["DateTime64(9, 'UTC')", ["'1970-01-01 00:00:00.000000001'", "'2024-01-31 12:00:00.123456789'"]],
  ['Time64(3)', ["'00:00:00.000'", "'10:00:00.123'"]],
  ['String', ["''", "'a'", "'1'", "'2024-01-31'", "'1.2.3.4'", "'nan'"]],
  ['FixedString(3)', ["''", "'a'", "'abc'"]],
  ['LowCardinality(String)', ["''", "'a'", "'1'"]],
  ['Bool', ['true', 'false']],
  ['UUID', ["'00000000-0000-0000-0000-000000000000'", "'61f0c404-5cb3-11e7-907b-a6006ad3dba0'"]],
  ['IPv4', ["'0.0.0.0'", "'1.2.3.4'", "'255.255.255.255'"]],
  ['IPv6', ["'::'", "'::1'", "'::ffff:1.2.3.4'"]],
  ["Enum8('a' = 1, 'b' = 2)", ["'a'", "'b'"]],
];
const NULLABLE = new Set([
  'UInt8',
  'Int64',
  'Int128',
  'Float64',
  'Decimal(9, 2)',
  'Date',
  'DateTime64(3)',
  'String',
  'Bool',
  'IPv4',
  "Enum8('a' = 1, 'b' = 2)",
]);
const COMPOSITES: readonly [string, readonly string[]][] = [
  ['LowCardinality(Nullable(String))', ['NULL', "''", "'a'"]],
  ['Array(UInt8)', ['[]', '[1]', '[1, 2]']],
  ['Array(Nullable(Float64))', ['[]', '[NULL]', '[nan, 0.1]']],
  ['Tuple(UInt8, String)', ["(0, '')", "(1, 'a')"]],
  ['Tuple(Int64, Float64)', ['(0, 0)', '(-1, 1.5)', '(1, nan)']],
  ['Map(String, UInt64)', ['map()', "map('a', 1)"]],
  ['IntervalDay', ['0', '1', '-1']],
  ['IntervalMonth', ['0', '1']],
  ['Nullable(IntervalSecond)', ['NULL', '1']],
  ['Tuple(IntervalDay, IntervalMonth)', ['(0, 0)', '(1, 1)']],
  ['Variant(UInt64, String)', ['NULL', '1', "'a'"]],
  ['Dynamic', ['NULL', '1', "'a'", '1.5']],
];
const LITERALS: readonly string[] = [
  '0',
  '1',
  '-1',
  '256',
  '4294967296',
  '18446744073709551615',
  '1.5',
  '0.1',
  '-0.',
  'nan',
  'inf',
  "''",
  "'a'",
  "'1'",
  "'2024-01-31'",
  "'2024-01-31 12:00:00'",
  "'1.2.3.4'",
  "'61f0c404-5cb3-11e7-907b-a6006ad3dba0'",
  'NULL',
  'true',
  '[1, 2]',
  "(1, 'a')",
  "map('a', 1)",
  'INTERVAL 1 DAY',
  'INTERVAL 1 MONTH',
  'toIntervalMillisecond(1)',
  'toDecimal32(1.5, 2)',
  "toDateTime64('2024-01-31 12:00:00.5', 3, 'UTC')",
  "toIPv4('1.2.3.4')",
];

const COLUMNS: readonly Operand[] = [
  ...SCALARS.map(([type, values]) => ({ label: type, type, values })),
  ...SCALARS.filter(([type]) => NULLABLE.has(type)).map(([type, values]) => ({
    label: `Nullable(${type})`,
    type: `Nullable(${type})`,
    values: ['NULL', ...values],
  })),
  ...COMPOSITES.map(([type, values]) => ({ label: type, type, values })),
];

/** Returns the column operand of the given type. */
export function column(label: string): Operand {
  const found = COLUMNS.find((operand) => operand.label === label);
  if (found === undefined) {
    throw new Error(`no column ${label}`);
  }
  return found;
}

/** Returns a literal operand for the given SQL. */
export function literal(sql: string): Operand {
  return { label: sql, literal: sql };
}

/** Returns the definition key of a ClickHouse expression. */
export function definitionKey(text: string): string {
  return structuralKey(
    clickhouseDialect.canonicalExpression(
      clickhouseDialect.parseExpressionOrThrow(q.uncached, text),
    ),
  );
}

export function difference(a: Outcome, b: Outcome): Difference {
  if ('rows' in a && 'rows' in b) {
    return a.rows === b.rows ? 'alike' : 'rows differ';
  }
  if ('error' in a && 'error' in b) {
    return a.error === b.error ? 'alike' : 'errors differ';
  }
  return 'one throws';
}

export function summary(outcome: Outcome): string {
  return 'error' in outcome
    ? `throws ${outcome.error} ${outcome.name ?? ''}`.trim()
    : outcome.rows.slice(0, 240);
}

/** Converts Boolean result values and types to their equivalent `UInt8` representation. */
export function boolAsUInt8(outcome: Outcome): Outcome {
  if ('error' in outcome) {
    return outcome;
  }
  const rows = outcome.rows.split('\n').map((line) => {
    const row = JSON.parse(line) as { type: string; value: unknown };
    const value = row.value === true ? 1 : row.value === false ? 0 : row.value;
    return JSON.stringify({ type: row.type.replaceAll('Bool', 'UInt8'), value });
  });
  return { rows: rows.join('\n') };
}

/** Returns every combination of row indices for the column operands. */
function rowCombinations(operands: readonly Operand[]): number[][] {
  let combinations: number[][] = [[]];
  for (const operand of operands) {
    const indices = 'values' in operand ? operand.values.map((_, i) => i) : [0];
    combinations = combinations.flatMap((prefix) => indices.map((i) => [...prefix, i]));
  }
  return combinations;
}

export function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) {
    return [[...items]];
  }
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

/** A database with one table per column operand, and the queries that evaluate expressions over them. */
export interface OperandTables {
  /** The database that holds the operand tables. */
  readonly database: string;
  /** Runs a statement that returns no rows. */
  command(query: string): Promise<void>;
  /** Runs a query and returns its rows, or the error ClickHouse throws. */
  evaluate(sql: string): Promise<Outcome>;
  /** Evaluates all forms together, then separately when the combined query throws. */
  evaluateForms(
    operands: readonly Operand[],
    forms: readonly Form[],
    rows?: readonly number[],
  ): Promise<{ texts: string[]; keys: string[]; outcomes: Outcome[] }>;
}

/**
 * Creates the operand tables before the tests of the calling file and drops
 * them afterwards. The returned methods work once the tests run.
 */
export function useOperandTables(): OperandTables {
  const database = `definition_keys_${Math.random().toString(36).slice(2, 8)}`;
  const tables = new Map<string, string>();
  let client: ClickHouseClientLike;

  beforeAll(async () => {
    client = createTestClient();
    await client.command({ query: `CREATE DATABASE ${database}` });
    for (const [index, operand] of COLUMNS.entries()) {
      if (!('type' in operand)) {
        continue;
      }
      const table = `${database}.c${index}`;
      tables.set(operand.label, table);
      await client.command({
        query: `CREATE TABLE ${table} (i UInt8, v ${operand.type}) ENGINE = Memory`,
      });
      const rows = operand.values.map((value, i) => `(${i}, CAST(${value} AS ${operand.type}))`);
      await client.command({ query: `INSERT INTO ${table} VALUES ${rows.join(', ')}` });
    }
  });

  afterAll(async () => {
    await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
    await client.close();
  });

  async function evaluate(sql: string): Promise<Outcome> {
    try {
      const result = await client.query({
        query: sql,
        format: 'JSONEachRow',
        clickhouse_settings: { output_format_json_quote_denormals: 1 },
      });
      return { rows: await result.text() };
    } catch (error) {
      if (error instanceof ClickHouseError) {
        return { error: error.code, name: error.type };
      }
      throw error;
    }
  }

  /** Builds a query that evaluates `forms` over `operands` and returns each result's type and value. */
  function over(
    operands: readonly Operand[],
    forms: readonly Form[],
    rows?: readonly number[],
  ): { texts: string[]; keys: string[]; sql: string } {
    const from: string[] = [];
    const order: string[] = [];
    const where: string[] = [];
    const references = operands.map((operand, i) => {
      if ('literal' in operand) {
        return operand.literal;
      }
      from.push(`${tables.get(operand.label)!} AS t${i}`);
      order.push(`t${i}.i`);
      if (rows !== undefined) {
        where.push(`t${i}.i = ${rows[i]!}`);
      }
      return `t${i}.v`;
    });
    const texts = forms.map((form) => form(references));
    const select = texts.map((text, k) => `toTypeName(${text}) AS t${k}, ${text} AS v${k}`);
    const tail =
      from.length === 0
        ? ''
        : ` FROM ${from.join(' CROSS JOIN ')}` +
          (where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`) +
          ` ORDER BY ${order.join(', ')}`;
    return { texts, keys: texts.map(definitionKey), sql: `SELECT ${select.join(', ')}${tail}` };
  }

  async function evaluateForms(
    operands: readonly Operand[],
    forms: readonly Form[],
    rows?: readonly number[],
  ): Promise<{ texts: string[]; keys: string[]; outcomes: Outcome[] }> {
    const all = over(operands, forms, rows);
    const together = await evaluate(all.sql);
    if ('rows' in together || forms.length === 1) {
      const outcomes = forms.map((_, k): Outcome => {
        if ('error' in together) {
          return together;
        }
        const lines = together.rows
          .split('\n')
          .filter((line) => line.length > 0)
          .map((line) => {
            const row = JSON.parse(line) as Record<string, unknown>;
            return JSON.stringify({ type: row[`t${k}`], value: row[`v${k}`] });
          });
        return { rows: lines.join('\n') };
      });
      return { texts: all.texts, keys: all.keys, outcomes };
    }
    const outcomes = await Promise.all(
      forms.map(async (form) => (await evaluateForms(operands, [form], rows)).outcomes[0]!),
    );
    return { texts: all.texts, keys: all.keys, outcomes };
  }

  return {
    database,
    command: async (query) => {
      await client.command({ query });
    },
    evaluate,
    evaluateForms,
  };
}

/** How the two operand orders of binary operators compare over every pair of operands. */
export interface OperandSwaps {
  /** The number of operator and operand-pair combinations evaluated. */
  compared: number;
  /** Pairs whose two orders share a definition key and return different rows. */
  sharedRowDifferences: {
    operator: string;
    operands: string;
    forward: string;
    backward: string;
  }[];
  /** Single rows that differ between the orders of a shared-key pair where one order throws. */
  rowDifferences: string[];
  /** The errors of shared-key pairs where one order throws, as `<operator> throws <code> <name>`. */
  sharedOneThrows: Set<string>;
  /** Pairs whose two orders return different rows, as `<operator> <left> | <right>`. */
  differing: Set<string>;
}

/** Evaluates `operator(x, y)` and `operator(y, x)` in separate queries. */
async function evaluateBothOrders(
  tables: OperandTables,
  operator: string,
  operands: readonly [Operand, Operand],
  rows?: readonly number[],
): Promise<{ sharesKey: boolean; forward: Outcome; backward: Outcome }> {
  const evaluateOrder = async (form: Form) => {
    const { keys, outcomes } = await tables.evaluateForms(operands, [form], rows);
    return { key: keys[0]!, outcome: outcomes[0]! };
  };
  const [forward, backward] = await Promise.all([
    evaluateOrder(([x, y]) => `${operator}(${x}, ${y})`),
    evaluateOrder(([x, y]) => `${operator}(${y}, ${x})`),
  ]);
  return {
    sharesKey: forward.key === backward.key,
    forward: forward.outcome,
    backward: backward.outcome,
  };
}

/**
 * Evaluates `operator(x, y)` and `operator(y, x)` for every pair of column and
 * literal operands, and compares the outcomes of the two orders.
 */
export async function compareOperandSwaps(
  tables: OperandTables,
  operators: readonly string[],
): Promise<OperandSwaps> {
  const literals = LITERALS.map(literal);
  const pairs: [Operand, Operand][] = [];
  for (const [i, left] of COLUMNS.entries()) {
    for (const right of [...COLUMNS.slice(i), ...literals]) {
      pairs.push([left, right]);
    }
  }
  for (const [i, left] of literals.entries()) {
    for (const right of literals.slice(i + 1)) {
      pairs.push([left, right]);
    }
  }
  const cases: {
    operator: string;
    operands: [Operand, Operand];
    sharesKey: boolean;
    difference: Difference;
    forward: Outcome;
    backward: Outcome;
  }[] = [];
  const operandLabels = (c: (typeof cases)[number]) =>
    c.operands.map((operand) => operand.label).join(' | ');
  let compared = 0;
  for (const operator of operators) {
    for (const operands of pairs) {
      const orders = await evaluateBothOrders(tables, operator, operands);
      compared += 1;
      const found = difference(orders.forward, orders.backward);
      if (found !== 'alike') {
        cases.push({ operator, operands, difference: found, ...orders });
      }
    }
  }

  // Compare rows for cases where one operand order throws.
  const shared = cases.filter((c) => c.sharesKey);
  const rowDifferences: string[] = [];
  for (const c of shared.filter((c) => c.difference === 'one throws')) {
    for (const rows of rowCombinations(c.operands)) {
      const { forward, backward } = await evaluateBothOrders(tables, c.operator, c.operands, rows);
      if (difference(forward, backward) === 'rows differ') {
        rowDifferences.push(`${c.operator} ${operandLabels(c)} ${rows}`);
      }
    }
  }
  return {
    compared,
    sharedRowDifferences: shared
      .filter((c) => c.difference === 'rows differ')
      .map((c) => ({
        operator: c.operator,
        operands: operandLabels(c),
        forward: summary(c.forward),
        backward: summary(c.backward),
      })),
    rowDifferences,
    sharedOneThrows: new Set(
      shared
        .filter((c) => c.difference === 'one throws')
        .map((c) => `${c.operator} ${summary('error' in c.forward ? c.forward : c.backward)}`),
    ),
    differing: new Set(
      cases
        .filter((c) => c.difference === 'rows differ')
        .map((c) => `${c.operator} ${operandLabels(c)}`),
    ),
  };
}
