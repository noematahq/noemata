import type { ClickHouseExpression, ClickHouseNode } from '@noemata/clickhouse-sql/ast.ts';
import { q } from '@noemata/sql/query_node.ts';
import { textExpressionTree } from '@noemata/clickhouse-sql/syntax_trees.ts';
import { identifierName, stringValue } from '@noemata/clickhouse-sql/text.ts';
import { walk } from '@noemata/clickhouse-sql/traverse.ts';

/**
 * Function names whose values depend on the current session.
 */
const SESSION_READERS: ReadonlySet<string> = new Set([
  'timezone',
  'timezoneof',
  'timezoneoffset',
  'getsetting',
  'getsettingordefault',
  'currentdatabase',
  'database',
  'currentschemas',
  'current_schemas',
  'currentuser',
  'current_user',
  'user',
  'currentprofiles',
  'currentroles',
  'enabledprofiles',
  'enabledroles',
  'defaultprofiles',
  'defaultroles',
  'queryid',
  'query_id',
  'initialqueryid',
  'initial_query_id',
  'initialquerystarttime',
  'hostname',
  'fqdn',
  'shardnum',
  'shardcount',
  'getclienthttpheader',
  'serveruuid',
  'uptime',
]);

/**
 * Date and time functions by name and the position of their optional time
 * zone argument. Without that argument, some inputs use the session time zone
 * to parse text, convert numbers, or return values without a named zone.
 */
const TIME_ZONE_ARGUMENT: ReadonlyMap<string, number> = new Map([
  ...[
    'toyear',
    'toquarter',
    'tomonth',
    'todayofyear',
    'todayofmonth',
    'tohour',
    'tominute',
    'tosecond',
    'tomillisecond',
    'tounixtimestamp',
    'tostartofyear',
    'tostartofisoyear',
    'tostartofquarter',
    'tostartofmonth',
    'tolastdayofmonth',
    'tomonday',
    'tostartofday',
    'tostartofhour',
    'tostartofminute',
    'tostartofsecond',
    'tostartofmillisecond',
    'tostartofmicrosecond',
    'tostartofnanosecond',
    'tostartoffiveminute',
    'tostartoffiveminutes',
    'tostartoftenminutes',
    'tostartoffifteenminutes',
    'totime',
    'totimewithfixeddate',
    'torelativeyearnum',
    'torelativequarternum',
    'torelativemonthnum',
    'torelativeweeknum',
    'torelativedaynum',
    'torelativehournum',
    'torelativeminutenum',
    'torelativesecondnum',
    'toisoyear',
    'toisoweek',
    'todaysinceyearzero',
    'toyyyymm',
    'toyyyymmdd',
    'toyyyymmddhhmmss',
    'timeslot',
    'fromunixtimestamp64second',
    'fromunixtimestamp64milli',
    'fromunixtimestamp64micro',
    'fromunixtimestamp64nano',
    'todatetime',
    'todatetime32',
    'todatetimeornull',
    'todatetimeorzero',
    'todatetimeordefault',
    'todate',
    'todate32',
    'todateornull',
    'todateorzero',
    'todateordefault',
    'todate32ornull',
    'todate32orzero',
    'todate32ordefault',
    'parsedatetimebesteffort',
    'parsedatetimebesteffortornull',
    'parsedatetimebesteffortorzero',
    'parsedatetimebesteffortus',
    'parsedatetimebesteffortusornull',
    'parsedatetimebesteffortusorzero',
    'parsedatetime32besteffort',
    'parsedatetime32besteffortornull',
    'parsedatetime32besteffortorzero',
    'snowflaketodatetime',
    'snowflaketodatetime64',
    'uuidv7todatetime',
    'yyyymmddhhmmsstodatetime',
  ].map((name): [string, number] => [name, 1]),
  ...[
    'todayofweek',
    'tostartofweek',
    'tolastdayofweek',
    'toweek',
    'toyearweek',
    'formatdatetime',
    'formatdatetimeinjodasyntax',
    'date_format',
    'datename',
    'datetrunc',
    'date_trunc',
    'fromunixtimestamp',
    'from_unixtime',
    'fromunixtimestampinjodasyntax',
    'todatetime64',
    'todatetime64ornull',
    'todatetime64orzero',
    'todatetime64ordefault',
    'parsedatetime',
    'parsedatetimeornull',
    'parsedatetimeorzero',
    'parsedatetimeinjodasyntax',
    'parsedatetimeinjodasyntaxornull',
    'parsedatetimeinjodasyntaxorzero',
    'parsedatetime64',
    'parsedatetime64ornull',
    'parsedatetime64orzero',
    'parsedatetime64injodasyntax',
    'parsedatetime64injodasyntaxornull',
    'parsedatetime64injodasyntaxorzero',
    'parsedatetime64besteffort',
    'parsedatetime64besteffortornull',
    'parsedatetime64besteffortorzero',
    'parsedatetime64besteffortus',
    'parsedatetime64besteffortusornull',
    'parsedatetime64besteffortusorzero',
    'snowflakeidtodatetime',
    'snowflakeidtodatetime64',
    'yyyymmddhhmmsstodatetime64',
  ].map((name): [string, number] => [name, 2]),
  ...['datediff', 'date_diff', 'timestampdiff', 'timestamp_diff', 'age'].map(
    (name): [string, number] => [name, 3],
  ),
  ['makedatetime', 6],
  ['makedatetime64', 8],
]);

/**
 * Calendar and formatting functions by name and argument position. Text and
 * numbers use the session time zone; `DateTime` values use the zone in their
 * type. Verified against ClickHouse 26.7.
 */
const CALENDAR_FIELDS: ReadonlyMap<string, number> = new Map([
  ...[
    'toyear',
    'toquarter',
    'tomonth',
    'todayofyear',
    'todayofmonth',
    'tohour',
    'tominute',
    'tosecond',
    'toyyyymm',
    'toyyyymmdd',
    'toyyyymmddhhmmss',
    'toisoyear',
    'toisoweek',
    'torelativeyearnum',
    'torelativequarternum',
    'torelativemonthnum',
    'torelativeweeknum',
    'torelativedaynum',
    'formatdatetime',
    'formatdatetimeinjodasyntax',
  ].map((name): [string, number] => [name, 0]),
  ['datename', 1],
]);

/** Date and time arithmetic functions whose result type names no time zone. */
const DATE_ARITHMETIC: ReadonlySet<string> = new Set([
  ...['add', 'subtract'].flatMap((verb) =>
    [
      'years',
      'quarters',
      'months',
      'weeks',
      'days',
      'hours',
      'minutes',
      'seconds',
      'milliseconds',
      'microseconds',
      'nanoseconds',
      'interval',
      'tupleofintervals',
    ].map((unit) => `${verb}${unit}`),
  ),
  'date_add',
  'dateadd',
  'timestamp_add',
  'timestampadd',
  'date_sub',
  'datesub',
  'timestamp_sub',
  'timestampsub',
  'changeyear',
  'changemonth',
  'changeday',
  'changehour',
  'changeminute',
  'changesecond',
]);

/** Cast functions whose second argument names the output type. */
const CAST_CALLS: ReadonlySet<string> = new Set([
  'cast',
  '_cast',
  'accuratecast',
  'accuratecastornull',
  'accuratecastordefault',
]);

const DATE_TYPE = /\bDate(Time(64)?|32)?\b/i;

/** Row scalars visible to an expression and the names they shadow. */
interface Scope {
  /** The expression of each row scalar. */
  scalars: ReadonlyMap<string, ClickHouseExpression>;
  /** Names that read physical columns inside the scalar being checked. */
  columns: ReadonlySet<string>;
  /** What evaluates the expression, named in each reason. */
  evaluator: string;
}

/** The reason an expression with text the parser cannot read is refused. */
const UNCHECKED = 'cannot be checked for functions that read the inserting session';

/**
 * Returns why `sql` may depend on the inserting session's `session_timezone`;
 * returns `undefined` when the expression has no detected dependency. See
 * {@link sessionDependenceOf}.
 */
export function sessionDependence(sql: string, evaluator: string): string | undefined {
  let expression: ClickHouseExpression;
  try {
    expression = textExpressionTree(sql, q.uncached);
  } catch {
    return UNCHECKED;
  }
  return sessionDependenceOf(expression, new Map(), null, evaluator);
}

/**
 * Returns why `expression` may depend on the inserting session's
 * `session_timezone`; returns `undefined` when the expression has no detected
 * dependency. A materialized view or a stored column uses the inserting
 * session's zone even when the reading query pins UTC. The check matches
 * function names because it has no argument types, and refuses text it
 * cannot read. `scalars` supplies the expressions of referenced row scalars.
 * `own` names the current scalar, whose self-reference reads its physical
 * column. `evaluator` names what evaluates the expression in the reason, such
 * as `a materialized view`.
 */
export function sessionDependenceOf(
  expression: ClickHouseExpression,
  scalars: ReadonlyMap<string, ClickHouseExpression>,
  own: string | null,
  evaluator: string,
): string | undefined {
  const scope: Scope = { scalars, columns: new Set(own === null ? [] : [own]), evaluator };
  let found: string | undefined;
  walk(expression, (node) => {
    found ??= 'raw' in node ? UNCHECKED : nodeDependence(node, scope);
    return found === undefined ? undefined : false;
  });
  return found;
}

/** Returns the session dependency of `node`, excluding its children. */
function nodeDependence(node: ClickHouseNode, scope: Scope): string | undefined {
  const zone = `${scope.evaluator} evaluates it in the time zone of the inserting session`;
  if ('cast' in node) {
    return castDependence(node.cast.type, zone);
  }
  if ('extract' in node) {
    return hasFixedZone(node.extract.expression, scope)
      ? undefined
      : `extracts ${node.extract.unit} from an expression without a time zone; ${zone}`;
  }
  if (!('call' in node)) {
    return undefined;
  }
  const { name, args } = node.call;
  const lower = name.toLowerCase();
  if (SESSION_READERS.has(lower)) {
    return `calls ${name}(), which ${scope.evaluator} evaluates in the inserting session`;
  }
  if (
    DATE_ARITHMETIC.has(lower) ||
    ((lower === 'plus' || lower === 'minus') && args.some(isInterval))
  ) {
    return `adds an interval to a date and time with ${name}, whose result names no time zone; ${zone}`;
  }
  if (CAST_CALLS.has(lower)) {
    const type = args[1];
    return type !== undefined && 'string' in type
      ? castDependence(stringValue(type), zone)
      : undefined;
  }
  if (lower === 'tostartofinterval') {
    return namesIntervalZone(args)
      ? undefined
      : `calls ${name} without a time zone argument; ${zone}`;
  }
  const position = TIME_ZONE_ARGUMENT.get(lower);
  if (position === undefined || args.length > position) {
    return undefined;
  }
  const field = CALENDAR_FIELDS.get(lower);
  const read = field === undefined ? undefined : args[field];
  return read !== undefined && hasFixedZone(read, scope)
    ? undefined
    : `calls ${name} without a time zone argument; ${zone}`;
}

/** Returns why a cast to `type` may use the session time zone. */
function castDependence(type: string, zone: string): string | undefined {
  return DATE_TYPE.test(type) && !type.includes("'")
    ? `casts to ${type}, which names no time zone; ${zone}`
    : undefined;
}

/**
 * Returns whether `expression` has a fixed time zone through a column, a row
 * scalar, or a conversion that names its zone.
 */
function hasFixedZone(expression: ClickHouseExpression, scope: Scope): boolean {
  if ('identifier' in expression) {
    const name = identifierName(expression.identifier);
    const body =
      name === undefined || scope.columns.has(name) ? undefined : scope.scalars.get(name);
    if (name === undefined || body === undefined) {
      return true;
    }
    return hasFixedZone(body, { ...scope, columns: new Set([...scope.columns, name]) });
  }
  if (!('call' in expression)) {
    return false;
  }
  const { name, args } = expression.call;
  const lower = name.toLowerCase();
  if (lower === 'totimezone') {
    return true;
  }
  if (lower === 'tostartofinterval') {
    return namesIntervalZone(args);
  }
  const position = TIME_ZONE_ARGUMENT.get(lower);
  const zone = position === undefined ? undefined : args[position];
  return zone !== undefined && 'string' in zone;
}

/**
 * Returns whether `toStartOfInterval(value, interval[, origin][, time_zone])`
 * names a time zone after the interval.
 */
function namesIntervalZone(args: readonly ClickHouseExpression[]): boolean {
  const last = args[args.length - 1];
  return args.length >= 3 && last !== undefined && 'string' in last;
}

function isInterval(expression: ClickHouseExpression): boolean {
  return (
    'interval' in expression ||
    ('call' in expression && expression.call.name.toLowerCase().startsWith('tointerval'))
  );
}
