import type { ClickHouseExpression } from '@noemata/clickhouse-sql/ast.ts';
import { parseExpression } from '@noemata/clickhouse-sql/parser.ts';
import { identifierName, stringValue } from '@noemata/clickhouse-sql/text.ts';
import { walk } from '@noemata/clickhouse-sql/traverse.ts';
import {
  comparand,
  compares,
  FLIPPED,
  likeInstance,
  likeRegex,
  regexInstance,
} from './value_patterns.ts';

/** Identifies a column, an optional map key, and an optional JSON path. */
export interface ValueTarget {
  column: string;
  key?: string;
  path?: readonly string[];
}

/** A row for a `JSONEachRow` insert. Map columns hold objects. */
export type GuidedRow = Record<string, unknown>;

/** A predicate that identifies values satisfying a condition for one target. */
interface Constraint {
  target: ValueTarget;
  accepts: (value: string) => boolean;
}

/** Functions that preserve enough of their first argument to use it as a target. */
const TRANSPARENT =
  /^(lower|upper|lowerUTF8|upperUTF8|trim|trimBoth|trimLeft|trimRight|nullif|coalesce|ifNull|assumeNotNull|toNullable|toLowCardinality|toString|to(U?Int\d+|Float\d+|Decimal\d+|Date|Date32|DateTime|DateTime64)(OrNull|OrZero|OrDefault)?|parseDateTime(32|64)?BestEffort(US)?(OrNull|OrZero)?|domain|domainWithoutWWW)$/;

/** These JSON readers take object keys as arguments after the first argument. */
const JSON_READER = /^(JSON(Extract\w*|Has|Length|Type)|simpleJSON\w+|visitParam\w+)$/;

/** These JSON readers return the object or array at their path. */
const CONTAINER_READER = /^JSON(ExtractKeys\w*|ExtractArrayRaw|Length)$/;

/** These functions read their second argument as a regular expression. */
const REGEX_READERS = new Set([
  'extract',
  'extractAll',
  'extractGroups',
  'extractAllGroups',
  'extractAllGroupsHorizontal',
  'extractAllGroupsVertical',
  'match',
  'countMatches',
  'replaceRegexpOne',
  'replaceRegexpAll',
]);

const COMPARISONS = new Set([
  'equals',
  'notEquals',
  'less',
  'lessOrEquals',
  'greater',
  'greaterOrEquals',
]);
const LIKES = new Set(['like', 'ilike', 'notLike', 'notILike']);
/** These conversions read their first argument as a number. */
const NUMERIC_PARSE =
  /^(to(U?Int\d+|Float\d+|Decimal\d+)(OrNull|OrZero|OrDefault)?|JSONExtract(U?Int|Float))$/;
/** Returns the text a `to…OrNull` number conversion named `name` parses, or `undefined` for another function. */
function numericOrNullPattern(name: string): RegExp | undefined {
  const match = /^to(U?)(Int|Float|Decimal)\d+OrNull$/.exec(name);
  if (match === null) {
    return undefined;
  }
  const sign = match[1] === 'U' ? '' : '-?';
  return match[2] === 'Int' ? new RegExp(`^${sign}\\d+$`) : new RegExp(`^${sign}\\d+(\\.\\d+)?$`);
}

/** These conversions read their first argument as a date or time. */
const DATE_PARSE = /^(parseDateTime\w*|toDate(Time)?(32|64)?(OrNull|OrZero)?)$/;
/** These map functions take a lambda over each key and value. */
const MAP_LAMBDAS = new Set([
  'mapFilter',
  'mapApply',
  'mapExists',
  'mapAll',
  'mapSort',
  'mapReverseSort',
]);
/** These functions apply a lambda to the elements of their array argument. */
const ARRAY_LAMBDAS = new Set(['arrayExists', 'arrayFilter', 'arrayCount']);
/** These functions look up an element in their first array argument. */
const ELEMENT_LOOKUPS = new Set(['has', 'indexOf', 'countEqual']);
/** These functions compare an expression with a list of literals. */
const LISTS = new Set(['has', 'hasAny', 'indexOf', 'transform', 'in', 'notIn']);
const CONTAINS = new Set([
  'position',
  'positionCaseInsensitive',
  'positionUTF8',
  'countSubstrings',
  'hasToken',
  'hasSubsequence',
]);

/** Values used when generating rows beyond the values collected from expressions. */
const GENERIC = [
  '',
  'x',
  '0',
  '1',
  '42',
  '-3',
  '1.5',
  'true',
  'false',
  '2026-01-01 00:00:00',
  'https://example.com/a/b?c=1',
  'a/b#c',
  '61f0c404-5cb3-11e7-907b-a6006ad3dba0',
];

/**
 * Generates rows that exercise ClickHouse expressions. It collects compared
 * values by target, generates mixed rows, and sets target values to make
 * expression conditions hold or fail.
 */
/** The items of an array or tuple literal, or of an `array(…)` call. */
function listItems(list: ClickHouseExpression): readonly ClickHouseExpression[] {
  if ('array' in list) {
    return list.array.items;
  }
  if ('tuple' in list) {
    return list.tuple.items;
  }
  return 'call' in list && list.call.name === 'array' ? list.call.args : [];
}

export class GuidedRows {
  private readonly values = new Map<string, Set<string>>();
  private readonly keys = new Map<string, Set<string>>();
  private readonly paths = new Map<string, { path: string[]; container?: 'object' | 'array' }[]>();
  private readonly literals = new Set<string>();
  /** Map keys assembled from literals and other keys in the same map. */
  private readonly spelledKeys = new Map<string, (string | { key: string })[][]>();
  private readonly expressions: { expression: ClickHouseExpression; predicate: boolean }[] = [];

  private readonly columns: ReadonlyMap<string, string>;
  private readonly materialized: ReadonlyMap<string, ClickHouseExpression>;
  private readonly random: () => number;

  /**
   * Creates rows for columns and materialized expressions. `random` must return
   * values in `[0, 1)`.
   */
  constructor(
    columns: ReadonlyMap<string, string>,
    materialized: ReadonlyMap<string, string>,
    random: () => number,
  ) {
    this.columns = columns;
    this.materialized = new Map(
      [...materialized].map(([name, sql]) => [name, parseExpression(sql)]),
    );
    this.random = random;
  }

  /**
   * Collects target values from `sql`. Set `predicate` when guided rows must
   * satisfy the whole expression; scalar expressions are exercised one
   * condition at a time.
   */
  add(sql: string, predicate: boolean): void {
    let parsed: ClickHouseExpression;
    try {
      parsed = parseExpression(sql);
    } catch {
      return;
    }
    this.expressions.push({ expression: parsed, predicate });
    walk(parsed, (node) => {
      if ('string' in node) {
        this.literals.add(stringValue(node));
      }
      if ('case' in node && node.case.operand !== undefined) {
        const target = this.targetOf(node.case.operand);
        for (const branch of node.case.branches) {
          const value = literalOf(branch.when);
          if (target !== undefined && value !== undefined) {
            this.record(target, value);
          }
        }
      }
      if ('call' in node || 'identifier' in node) {
        const target = this.targetOf(node);
        if (target?.key !== undefined) {
          this.recordKey(target.column, target.key);
        }
      }
      if ('call' in node) {
        this.harvestCall(node.call.name, node.call.args);
      }
    });
  }

  /**
   * Returns a row with generated values. Fields in one `Nested` column share
   * an array length.
   */
  row(): GuidedRow {
    const row: GuidedRow = {};
    const lengths = new Map<string, number>();
    for (const [column, type] of this.columns) {
      const element = /^Array\((.*)\)$/.exec(type)?.[1];
      if (element === undefined) {
        const value = this.randomValue(column, type);
        if (value !== undefined) {
          row[column] = value;
        }
        continue;
      }
      const group = column.includes('.') ? column.slice(0, column.indexOf('.')) : column;
      const length = lengths.get(group) ?? Math.floor(this.random() * 4);
      lengths.set(group, length);
      const values = Array.from({ length }, () => this.randomValue(column, element));
      if (values.every((value) => value !== undefined)) {
        row[column] = values;
      }
    }
    return row;
  }

  /**
   * Attempts to return rows that satisfy each predicate and exercise each scalar
   * condition. Generates `perPredicate` rows per predicate and `perScalar`
   * rows per scalar.
   */
  guided(perPredicate: number, perScalar: number): GuidedRow[] {
    const rows: GuidedRow[] = [];
    for (const { expression, predicate } of this.expressions) {
      const conditions = conditionsOf(expression);
      const condition = conditions[0] === expression;
      for (let i = 0; i < (predicate ? perPredicate : perScalar); i++) {
        const row = this.row();
        if (predicate) {
          this.satisfy(row, expression, true);
        } else if (condition && i < 2) {
          this.satisfy(row, expression, i === 0);
        } else if (conditions.length > 0) {
          this.satisfy(row, this.pick(conditions), this.random() < 0.6);
        }
        rows.push(row);
      }
    }
    return rows;
  }

  /** Collects target values, map keys, and JSON paths used by `name(args)`. */
  private harvestCall(name: string, args: readonly ClickHouseExpression[]): void {
    const [first, second] = args;
    const subject = first === undefined ? undefined : this.targetOf(first);
    if (name === 'arrayElement' && first !== undefined && second !== undefined) {
      this.harvestSpelledKey(first, second);
    }
    if (MAP_LAMBDAS.has(name) && first !== undefined && second !== undefined && 'lambda' in first) {
      this.harvestKeyPrefixes(first.lambda.params[0], first.lambda.body, second);
    }
    if (
      ARRAY_LAMBDAS.has(name) &&
      first !== undefined &&
      second !== undefined &&
      'lambda' in first
    ) {
      this.harvestArrayElements(first.lambda.params[0], first.lambda.body, second);
    }
    if (subject !== undefined) {
      const hints = NUMERIC_PARSE.test(name)
        ? ['0', '1', '7', '42']
        : DATE_PARSE.test(name)
          ? ['2026-01-01 00:00:00', '2026-01-01T12:30:00Z']
          : [];
      for (const hint of hints) {
        this.record(subject, hint);
      }
    }
    if ((name === 'mapContains' || name === 'mapContainsKey') && subject !== undefined) {
      const key = second === undefined ? undefined : literalOf(second);
      if (key !== undefined && subject.key === undefined && subject.path === undefined) {
        this.recordKey(subject.column, key);
      }
    }
    if (first !== undefined && second !== undefined && args.length === 2 && COMPARISONS.has(name)) {
      for (const [side, other] of [
        [first, second],
        [second, first],
      ] as const) {
        const target = this.targetOf(side);
        const value = literalOf(other);
        if (target !== undefined && value !== undefined) {
          this.record(target, value);
          const number = Number(value);
          if (value !== '' && Number.isFinite(number)) {
            this.record(target, String(number - 1));
            this.record(target, String(number + 1));
          }
        }
      }
    }
    // Collect literal values for every target read by the other expression.
    for (const [list, expression] of [
      [first, second],
      [second, first],
    ] as const) {
      if (
        list === undefined ||
        expression === undefined ||
        this.targetOf(expression) !== undefined
      ) {
        continue;
      }
      const items = listItems(list);
      const literals = [literalOf(list), ...items.map(literalOf)].filter(
        (item) => item !== undefined,
      );
      const listed =
        (LISTS.has(name) && items.length > 0) ||
        (COMPARISONS.has(name) && literalOf(list) !== undefined);
      if (listed) {
        for (const target of this.targetsIn(expression)) {
          for (const value of literals) {
            this.record(target, value);
          }
        }
      }
    }
    if (subject === undefined || second === undefined) {
      return;
    }
    if (ELEMENT_LOOKUPS.has(name)) {
      const value = literalOf(second);
      if (value !== undefined) {
        this.record(subject, value);
      }
      return;
    }
    if (REGEX_READERS.has(name)) {
      const pattern = literalOf(second);
      const instance = pattern === undefined ? undefined : regexInstance(pattern);
      if (instance !== undefined) {
        this.record(subject, instance);
      }
      return;
    }
    if ((name === 'in' || name === 'notIn') && 'tuple' in second) {
      for (const item of second.tuple.items) {
        const value = literalOf(item);
        if (value !== undefined) {
          this.record(subject, value);
        }
      }
    }
    if (name === 'transform' && 'array' in second) {
      for (const item of second.array.items) {
        const value = literalOf(item);
        if (value !== undefined) {
          this.record(subject, value);
        }
      }
    }
    const pattern = literalOf(second);
    if (pattern === undefined) {
      return;
    }
    if (LIKES.has(name)) {
      this.record(subject, likeInstance(pattern));
    } else if (name === 'startsWith') {
      this.record(subject, `${pattern}x`);
    } else if (name === 'endsWith') {
      this.record(subject, `x${pattern}`);
    } else if (CONTAINS.has(name)) {
      this.record(subject, `x ${pattern} x`);
    }
  }

  /** Returns the column, map key, or JSON path read by `node`, when identifiable. */
  private targetOf(node: ClickHouseExpression): ValueTarget | undefined {
    if ('identifier' in node) {
      const name = identifierName(node.identifier);
      if (name === undefined) {
        return undefined;
      }
      const materialized = this.materialized.get(name);
      if (materialized !== undefined) {
        return this.targetOf(materialized);
      }
      return this.columns.has(name) ? { column: name } : undefined;
    }
    if (!('call' in node)) {
      return undefined;
    }
    const [first, ...rest] = node.call.args;
    if (first === undefined) {
      return undefined;
    }
    const base = this.targetOf(first);
    const name = node.call.name;
    if (name === 'arrayElement' && rest.length === 1 && 'string' in rest[0]!) {
      return base !== undefined && base.key === undefined && base.path === undefined
        ? { column: base.column, key: stringValue(rest[0]) }
        : undefined;
    }
    if (JSON_READER.test(name) && rest.every((arg) => 'string' in arg)) {
      if (base === undefined || base.path !== undefined) {
        return undefined;
      }
      const strings = rest.map((arg) => ('string' in arg ? stringValue(arg) : ''));
      // `JSONExtract` ends its arguments with the result type.
      const typed = name === 'JSONExtract' || name.startsWith('JSONExtractKeysAndValues');
      const type = typed ? strings[strings.length - 1] : undefined;
      const path = typed ? strings.slice(0, -1) : strings;
      const container = CONTAINER_READER.test(name)
        ? name === 'JSONExtractArrayRaw'
          ? 'array'
          : 'object'
        : type?.startsWith('Array')
          ? 'array'
          : type?.startsWith('Map') || type?.startsWith('Tuple')
            ? 'object'
            : undefined;
      if (path.length === 0) {
        return base;
      }
      this.recordPath(base, path, container);
      return { ...base, path };
    }
    return TRANSPARENT.test(name) ? base : undefined;
  }

  /** Collects `map[concat(...)]` keys built from literals and keys in the same map. */
  private harvestSpelledKey(map: ClickHouseExpression, key: ClickHouseExpression): void {
    const target = this.targetOf(map);
    if (target === undefined || target.key !== undefined || !('call' in key)) {
      return;
    }
    if (key.call.name !== 'concat') {
      return;
    }
    const parts: (string | { key: string })[] = [];
    for (const part of key.call.args) {
      const literal = literalOf(part);
      const read = literal === undefined ? this.targetOf(part) : undefined;
      if (literal !== undefined) {
        parts.push(literal);
      } else if (
        read?.column === target.column &&
        read.key !== undefined &&
        read.path === undefined
      ) {
        parts.push({ key: read.key });
      } else {
        return;
      }
    }
    const spelled = this.spelledKeys.get(target.column) ?? [];
    spelled.push(parts);
    this.spelledKeys.set(target.column, spelled);
  }

  /**
   * Records each literal element of `array` for every target that `body`
   * compares with the lambda `parameter`, as in
   * `arrayExists(f -> Attributes['k'] = f, array('a', 'b'))`.
   */
  private harvestArrayElements(
    parameter: string | undefined,
    body: ClickHouseExpression,
    array: ClickHouseExpression,
  ): void {
    const elements = listItems(array)
      .map(literalOf)
      .filter((item) => item !== undefined);
    if (parameter === undefined || elements.length === 0) {
      return;
    }
    walk(body, (node) => {
      if (!('call' in node) || node.call.name !== 'equals' || node.call.args.length !== 2) {
        return undefined;
      }
      const [left, right] = node.call.args;
      const isParameter = (side: ClickHouseExpression) =>
        'identifier' in side && identifierName(side.identifier) === parameter;
      const other = isParameter(left!) ? right! : isParameter(right!) ? left! : undefined;
      const target = other === undefined ? undefined : this.targetOf(other);
      if (target !== undefined) {
        for (const element of elements) {
          this.record(target, element);
        }
      }
      return undefined;
    });
  }

  /** Collects map keys selected by comparing a lambda's key parameter with a literal. */
  private harvestKeyPrefixes(
    parameter: string | undefined,
    body: ClickHouseExpression,
    map: ClickHouseExpression,
  ): void {
    const target = this.targetOf(map);
    if (parameter === undefined || target === undefined || target.key !== undefined) {
      return;
    }
    walk(body, (node) => {
      if (!('call' in node) || node.call.args.length !== 2) {
        return undefined;
      }
      const [subject, pattern] = node.call.args;
      const literal = literalOf(pattern!);
      if (
        literal === undefined ||
        !('identifier' in subject!) ||
        identifierName(subject.identifier) !== parameter
      ) {
        return undefined;
      }
      const name = node.call.name;
      const key =
        name === 'startsWith'
          ? `${literal}x`
          : name === 'endsWith'
            ? `x${literal}`
            : LIKES.has(name)
              ? likeInstance(literal)
              : name === 'equals'
                ? literal
                : undefined;
      if (key !== undefined) {
        this.recordKey(target.column, key);
      }
      return undefined;
    });
  }

  /** Returns the outermost targets inside `node`. */
  private targetsIn(node: ClickHouseExpression): ValueTarget[] {
    const targets: ValueTarget[] = [];
    walk(node, (child) => {
      if (!('call' in child) && !('identifier' in child)) {
        return undefined;
      }
      const target = this.targetOf(child);
      if (target === undefined) {
        return undefined;
      }
      targets.push(target);
      return false;
    });
    return targets;
  }

  private record(target: ValueTarget, value: string): void {
    if (target.key !== undefined) {
      this.recordKey(target.column, target.key);
    }
    const key = targetKey(target);
    let values = this.values.get(key);
    if (values === undefined) {
      values = new Set();
      this.values.set(key, values);
    }
    values.add(value);
  }

  private recordKey(column: string, key: string): void {
    let keys = this.keys.get(column);
    if (keys === undefined) {
      keys = new Set();
      this.keys.set(column, keys);
    }
    keys.add(key);
  }

  private recordPath(base: ValueTarget, path: string[], container?: 'object' | 'array'): void {
    if (base.key !== undefined) {
      this.recordKey(base.column, base.key);
    }
    const key = targetKey(base);
    const paths = this.paths.get(key) ?? [];
    const known = paths.find((entry) => entry.path.join('\u0000') === path.join('\u0000'));
    if (known === undefined) {
      paths.push(container === undefined ? { path } : { path, container });
    } else if (container !== undefined) {
      known.container = container;
    }
    this.paths.set(key, paths);
  }

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.random() * items.length)]!;
  }

  /** Returns a harvested value, a generic value, or a JSON document for `target`. */
  private valueFor(target: ValueTarget): string {
    const harvested = [...(this.values.get(targetKey(target)) ?? [])];
    const paths = this.paths.get(targetKey(target)) ?? [];
    const roll = this.random();
    if (paths.length > 0 && roll < 0.4) {
      let document = '{}';
      for (const { path, container } of paths) {
        if (this.random() < 0.6) {
          const leaf = [...(this.values.get(targetKey({ ...target, path })) ?? [])];
          const value =
            container === 'array'
              ? '["a","b"]'
              : container === 'object'
                ? '{"a":"x","b":"y"}'
                : leaf.length > 0 && this.random() < 0.7
                  ? this.pick(leaf)
                  : this.pick(GENERIC);
          document = setJSON(document, path, value);
        }
      }
      return document;
    }
    // Include values other than the empty string when a key is compared only with `''`.
    if (harvested.length > 0 && roll < (harvested.some((value) => value !== '') ? 0.7 : 0.3)) {
      return this.pick(harvested);
    }
    return this.random() < 0.7 || this.literals.size === 0
      ? this.pick(GENERIC)
      : this.pick([...this.literals]);
  }

  private randomValue(column: string, type: string): unknown {
    const inner = unwrapType(type);
    if (inner.startsWith('Map(')) {
      const map: Record<string, string> = {};
      for (const key of this.keys.get(column) ?? []) {
        if (this.random() < 0.5) {
          map[key] = this.valueFor({ column, key });
        }
      }
      for (const parts of this.spelledKeys.get(column) ?? []) {
        const spelled = parts.map((part) => (typeof part === 'string' ? part : map[part.key]));
        if (spelled.every((part) => part !== undefined) && this.random() < 0.8) {
          const key = spelled.join('');
          map[key] = this.valueFor({ column, key });
        }
      }
      if (this.random() < 0.2) {
        map[`other.${Math.floor(this.random() * 5)}`] = this.pick(GENERIC);
      }
      return map;
    }
    if (inner === 'String' || inner.startsWith('FixedString')) {
      return this.valueFor({ column });
    }
    if (inner.startsWith('DateTime')) {
      const at = Date.UTC(2026, 0, 1) + Math.floor(this.random() * 86_400_000);
      return new Date(at).toISOString().replace('T', ' ').replace('Z', '');
    }
    if (inner === 'Date' || inner === 'Date32') {
      return '2026-01-01';
    }
    if (/^U?Int\d+$|^Float\d+$|^Decimal/.test(inner)) {
      const harvested = [...(this.values.get(targetKey({ column })) ?? [])]
        .map(Number)
        .filter((value) => Number.isFinite(value) && (!inner.startsWith('U') || value >= 0));
      if (harvested.length > 0 && this.random() < 0.6) {
        return this.pick(harvested);
      }
      const roll = this.random();
      const integer = roll < 0.2 ? 0 : roll < 0.3 ? 1 : Math.floor(this.random() * 10_000);
      return /^U?Int/.test(inner) ? integer : Math.round(this.random() * 100_000) / 100;
    }
    if (inner === 'Bool') {
      return this.random() < 0.5;
    }
    return undefined;
  }

  /**
   * Sets row targets to make `node` hold or fail. `within` contains constraints
   * from enclosing `AND` expressions.
   */
  private satisfy(
    row: GuidedRow,
    node: ClickHouseExpression,
    positive: boolean,
    within: readonly Constraint[] = [],
  ): void {
    if ('case' in node) {
      const branch = this.pick(node.case.branches);
      if (node.case.operand === undefined) {
        this.satisfy(row, branch.when, positive, within);
        if (positive) {
          // Set targets used by the selected result branch.
          for (const target of this.targetsIn(branch.then)) {
            if ((this.get(row, target) ?? '') === '') {
              this.set(row, target, this.pool(target).find((value) => value !== '') ?? 'x');
            }
          }
        }
      } else {
        const target = this.targetOf(node.case.operand);
        const value = literalOf(branch.when);
        if (target !== undefined && value !== undefined) {
          this.set(row, target, value);
        }
      }
      return;
    }
    if ('identifier' in node) {
      // A `Bool` column read as a condition, such as `IsMonotonic` in `… AND IsMonotonic`.
      const target = this.targetOf(node);
      if (
        target !== undefined &&
        target.key === undefined &&
        target.path === undefined &&
        unwrapType(this.columns.get(target.column) ?? '') === 'Bool'
      ) {
        this.set(row, target, String(positive));
      }
      return;
    }
    if (!('call' in node)) {
      return;
    }
    const { name, args } = node.call;
    if (name === 'and' || name === 'or') {
      if ((name === 'and') !== positive) {
        this.satisfy(row, this.pick(args), positive, within);
        return;
      }
      const constraints = [...within];
      for (const arg of args) {
        const constraint = this.constraintOf(arg, positive);
        if (constraint !== undefined) {
          constraints.push(constraint);
        }
      }
      for (const arg of args) {
        this.satisfy(row, arg, positive, constraints);
      }
      return;
    }
    if (name === 'not' && args.length === 1) {
      this.satisfy(row, args[0]!, !positive, within);
      return;
    }
    // `coalesce(condition, false)` holds when the condition holds.
    if (name === 'coalesce' && args.length === 2 && literalOf(args[1]!) === 'false') {
      this.satisfy(row, args[0]!, positive, within);
      return;
    }
    if ((name === 'mapContains' || name === 'mapContainsKey') && args.length === 2) {
      const map = this.targetOf(args[0]!);
      const key = literalOf(args[1]!);
      if (map !== undefined && key !== undefined && map.key === undefined) {
        const target = { column: map.column, key };
        const present = isRecord(row[map.column]) && key in (row[map.column] as object);
        if (positive && !present) {
          this.set(row, target, this.valueFor(target) || 'x');
        } else if (!positive && present) {
          this.unset(row, target);
        }
      }
      return;
    }
    const atom = this.atom(name, args);
    if (atom === undefined) {
      // Exercise an inner condition when the outer condition reads an expression.
      const inner = args.flatMap(conditionsOf);
      if (inner.length > 0) {
        this.satisfy(row, this.pick(inner), this.random() < 0.7);
      }
      return;
    }
    const key = targetKey(atom.target);
    const accepted = (value: string) =>
      atom.test(value) === positive &&
      within.every(
        (constraint) => targetKey(constraint.target) !== key || constraint.accepts(value),
      );
    const current = this.get(row, atom.target);
    if (current !== undefined && accepted(current)) {
      return;
    }
    const candidates = atom.candidates(positive);
    const choice =
      candidates.find(accepted) ?? candidates.find((value) => atom.test(value) === positive);
    if (choice !== undefined) {
      this.set(row, atom.target, choice);
    }
  }

  /** Returns the constraint `node` places on its target, when it has one. */
  private constraintOf(node: ClickHouseExpression, positive: boolean): Constraint | undefined {
    if (!('call' in node)) {
      return undefined;
    }
    if (node.call.name === 'not' && node.call.args.length === 1) {
      return this.constraintOf(node.call.args[0]!, !positive);
    }
    const atom = this.atom(node.call.name, node.call.args);
    return atom === undefined
      ? undefined
      : { target: atom.target, accepts: (value) => atom.test(value) === positive };
  }

  /**
   * Returns a condition's target, value check, and candidate values. Returns
   * `undefined` when the condition has no identifiable target.
   */
  private atom(
    name: string,
    args: readonly ClickHouseExpression[],
  ):
    | {
        target: ValueTarget;
        test: (value: string) => boolean;
        candidates: (holds: boolean) => string[];
      }
    | undefined {
    const [first, second] = args;
    if (first === undefined) {
      return undefined;
    }
    if ((name === 'empty' || name === 'notEmpty') && args.length === 1) {
      const target = this.targetOf(first);
      const empty = name === 'empty';
      return target === undefined
        ? undefined
        : {
            target,
            test: (value) => (value === '') === empty,
            candidates: (holds) => [holds === empty ? '' : 'x', ...this.pool(target)],
          };
    }
    if ((name === 'isNull' || name === 'isNotNull') && args.length === 1 && 'call' in first) {
      // `toUInt64OrNull(x) IS NOT NULL` holds for the values that the conversion parses.
      const parsed = numericOrNullPattern(first.call.name);
      const target = parsed === undefined ? undefined : this.targetOf(first);
      const present = name === 'isNotNull';
      return parsed === undefined || target === undefined
        ? undefined
        : {
            target,
            test: (value) => parsed.test(value) === present,
            candidates: (holds) => [holds === present ? '1' : 'x', ...this.pool(target)],
          };
    }
    if (second === undefined || args.length !== 2) {
      return undefined;
    }
    if (COMPARISONS.has(name)) {
      for (const [side, other, operator] of [
        [first, second, name],
        [second, first, FLIPPED[name] ?? name],
      ] as const) {
        const target = this.targetOf(side);
        const literal = literalOf(other);
        if (target !== undefined && literal !== undefined) {
          return {
            target,
            test: (value) => compares(operator, value, literal),
            candidates: (holds) => [comparand(operator, literal, holds), ...this.pool(target)],
          };
        }
      }
      return undefined;
    }
    const target = this.targetOf(first);
    if (target === undefined) {
      return undefined;
    }
    let test: ((value: string) => boolean) | undefined;
    let instances: string[] = [];
    if ((name === 'in' || name === 'notIn') && 'tuple' in second) {
      const items = second.tuple.items.map(literalOf).filter((item) => item !== undefined);
      test = (value) => items.includes(value);
      instances = this.shuffle(items);
    } else {
      const pattern = literalOf(second);
      if (pattern === undefined) {
        return undefined;
      }
      if (LIKES.has(name)) {
        const regex = likeRegex(pattern, /ilike/i.test(name));
        test = (value) => regex.test(value);
        instances = [likeInstance(pattern)];
      } else if (name === 'startsWith') {
        test = (value) => value.startsWith(pattern);
        instances = [`${pattern}x`];
      } else if (name === 'endsWith') {
        test = (value) => value.endsWith(pattern);
        instances = [`x${pattern}`];
      } else if (CONTAINS.has(name)) {
        test = (value) => value.includes(pattern);
        instances = [`x ${pattern} x`];
      }
    }
    if (test === undefined) {
      return undefined;
    }
    const matches = test;
    const negated = name.startsWith('not');
    return {
      target,
      test: (value) => matches(value) !== negated,
      candidates: (holds) =>
        holds !== negated
          ? [...instances, ...this.pool(target)]
          : [...this.pool(target), '', 'zz', '~'],
    };
  }

  /** Returns harvested and generic values for `target` in random order. */
  private pool(target: ValueTarget): string[] {
    return this.shuffle([...(this.values.get(targetKey(target)) ?? []), ...GENERIC]);
  }

  private shuffle<T>(items: readonly T[]): T[] {
    const shuffled = [...items];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    return shuffled;
  }

  /** Returns the text held at `target`. Missing map keys and JSON paths return `''`. */
  private get(row: GuidedRow, target: ValueTarget): string | undefined {
    let value: unknown = row[target.column];
    if (target.key !== undefined) {
      value = isRecord(value) ? (value[target.key] ?? '') : '';
    }
    if (target.path !== undefined) {
      let node: unknown;
      try {
        node = JSON.parse(typeof value === 'string' ? value : '');
      } catch {
        return '';
      }
      for (const part of target.path) {
        node = isRecord(node) ? node[part] : undefined;
      }
      return node === undefined || node === null
        ? ''
        : typeof node === 'object'
          ? JSON.stringify(node)
          : String(node);
    }
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : undefined;
  }

  private set(row: GuidedRow, target: ValueTarget, value: string): void {
    const type = this.columns.get(target.column) ?? '';
    if (target.key === undefined) {
      const current =
        typeof row[target.column] === 'string' ? (row[target.column] as string) : '{}';
      const text = target.path === undefined ? value : setJSON(current, target.path, value);
      const typed = typedValue(type, text);
      if (typed !== undefined) {
        row[target.column] = typed;
      }
      return;
    }
    const map = isRecord(row[target.column]) ? (row[target.column] as Record<string, string>) : {};
    map[target.key] =
      target.path === undefined ? value : setJSON(map[target.key] ?? '{}', target.path, value);
    row[target.column] = map;
  }

  private unset(row: GuidedRow, target: ValueTarget): void {
    const map = row[target.column];
    if (isRecord(map) && target.key !== undefined) {
      delete map[target.key];
    }
  }
}

/** Returns comparisons, logical calls, and `CASE`/`if` conditions inside `expression`. */
function conditionsOf(expression: ClickHouseExpression): ClickHouseExpression[] {
  const conditions: ClickHouseExpression[] = [];
  walk(expression, (node) => {
    if ('case' in node) {
      conditions.push(node);
    }
    if (
      'call' in node &&
      (COMPARISONS.has(node.call.name) ||
        LIKES.has(node.call.name) ||
        CONTAINS.has(node.call.name) ||
        [
          'and',
          'or',
          'not',
          'in',
          'notIn',
          'startsWith',
          'endsWith',
          'mapContains',
          'empty',
          'notEmpty',
        ].includes(node.call.name))
    ) {
      conditions.push(node as ClickHouseExpression);
    }
  });
  return conditions;
}

function literalOf(node: ClickHouseExpression): string | undefined {
  if ('string' in node) {
    return stringValue(node);
  }
  if ('number' in node) {
    return node.number.text;
  }
  if ('bool' in node) {
    return String(node.bool.value);
  }
  if ('call' in node && node.call.name === 'negate' && node.call.args.length === 1) {
    const inner = literalOf(node.call.args[0]!);
    return inner === undefined ? undefined : `-${inner}`;
  }
  return undefined;
}

function targetKey(target: ValueTarget): string {
  return JSON.stringify([target.column, target.key ?? null, target.path ?? null]);
}

/** Returns `document` with `value` at `path`, converting numeric text to a JSON number. */
function setJSON(document: string, path: readonly string[], value: string): string {
  let root: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(document);
    root = isRecord(parsed) ? parsed : {};
  } catch {
    root = {};
  }
  let node = root;
  for (const part of path.slice(0, -1)) {
    const child = node[part];
    node[part] = isRecord(child) ? child : {};
    node = node[part] as Record<string, unknown>;
  }
  const number = Number(value);
  node[path[path.length - 1]!] = /^[[{]/.test(value)
    ? (JSON.parse(value) as unknown)
    : value !== '' && Number.isFinite(number)
      ? number
      : value;
  return JSON.stringify(root);
}

/** Converts `text` to a JavaScript value for supported ClickHouse types. */
function typedValue(type: string, text: string): unknown {
  const inner = unwrapType(type);
  if (inner === 'String' || inner.startsWith('FixedString')) {
    return text;
  }
  if (inner === 'Bool') {
    return text === 'true' ? true : text === 'false' ? false : undefined;
  }
  if (/^U?Int\d+$|^Float\d+$|^Decimal/.test(inner)) {
    const number = Number(text);
    return text !== '' && Number.isFinite(number) && (!inner.startsWith('U') || number >= 0)
      ? number
      : undefined;
  }
  return undefined;
}

/** Returns `type` without its `LowCardinality` and `Nullable` wrappers. */
function unwrapType(type: string): string {
  return type.replace(/^LowCardinality\((.*)\)$/, '$1').replace(/^Nullable\((.*)\)$/, '$1');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
