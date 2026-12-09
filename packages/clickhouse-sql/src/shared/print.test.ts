import { describe, expect, it } from 'vitest';
import { SQLParseError } from './parse_error.ts';
import { parse, parseExpression } from './parser.ts';
import { print } from './print.ts';
import { noemataStatements } from './testing/fixtures.ts';
import { withoutSpans } from './testing/without_spans.ts';

/** Print, re-parse and print again; the second print must equal the first. */
function roundTrip(sql: string): string {
  const printed = print(parse(sql));
  expect(print(parse(printed))).toBe(printed);
  return printed;
}

function roundTripExpression(sql: string): string {
  const printed = print(parseExpression(sql));
  expect(print(parseExpression(printed))).toBe(printed);
  return printed;
}

describe('print', () => {
  it('re-derives parentheses from ClickHouse priorities', () => {
    expect(
      roundTrip(
        'SELECT (a + b) * c, a + b * c, -(a * b), -a * b, NOT (a AND b), NOT a AND b, a - -b',
      ),
    ).toBe('SELECT (a + b) * c, a + b * c, -(a * b), -a * b, NOT (a AND b), NOT a AND b, a - -b');
    expect(
      roundTrip(
        'SELECT (a AND b) AND c, a AND (b OR c), (a = b) = c, (a AS x) + 1, c ? (d AS e) : f',
      ),
    ).toBe('SELECT (a AND b) AND c, a AND (b OR c), a = b = c, (a AS x) + 1, c ? (d AS e) : f');
    expect(
      roundTrip(
        'SELECT (a + b)::Int8, -1::Int8, (-x)::Int8, (a + b)[1], x IN (1), x IN (1, 2), (1,)',
      ),
    ).toBe('SELECT (a + b)::Int8, -1::Int8, (-x)::Int8, (a + b)[1], x IN (1), x IN (1, 2), (1,)');
  });

  it("keeps the parentheses of a unary operand at the operator's own priority", () => {
    expect(roundTrip("SELECT -(ts AT TIME ZONE 'UTC'), -ts AT TIME ZONE 'UTC', NOT (NOT a)")).toBe(
      "SELECT -(ts AT TIME ZONE 'UTC'), -ts AT TIME ZONE 'UTC', NOT (NOT a)",
    );
  });

  it('spells match as REGEXP, which every supported server reads', () => {
    expect(roundTrip("SELECT match(s, '^a'), s REGEXP '^a'")).toBe(
      "SELECT match(s, '^a'), s REGEXP '^a'",
    );
  });

  it('keeps literals as written and quotes names that need it', () => {
    expect(
      roundTrip("SELECT 'it''s', 1e3, 0x1F, `a b`.c, \"from\", json.a[].b.:`Array(Int64)`"),
    ).toBe("SELECT 'it''s', 1e3, 0x1F, `a b`.c, `from`, json.a[].b.:`Array(Int64)`");
  });

  it('spells every clause', () => {
    expect(
      roundTrip(
        "with 1 as one, c as (select 2) select distinct on (a) a, b bee from db.t x final sample 1/2 offset 1/3 array join arr as e left array join f global any left join u using (k), v prewhere p where w group by a with rollup with totals having h window w as (order by o) qualify q order by a desc nulls first collate 'en' with fill from 1 to 9 step 2 interpolate (b as b + 1) limit 1, 2 by a limit 5, 10 with ties settings max_threads = 1, x = {'k': 'v'}, y into outfile '/dev/null' truncate format JSON settings z = 1",
      ),
    ).toBe(
      "WITH 1 AS one, c AS (SELECT 2) SELECT DISTINCT ON (a) a, b AS bee FROM db.t AS x FINAL SAMPLE 1 / 2 OFFSET 1 / 3 ARRAY JOIN arr AS e LEFT ARRAY JOIN f GLOBAL ANY LEFT JOIN u USING (k), v PREWHERE p WHERE w GROUP BY a WITH ROLLUP WITH TOTALS HAVING h WINDOW w AS (ORDER BY o) QUALIFY q ORDER BY a DESC NULLS FIRST COLLATE 'en' WITH FILL FROM 1 TO 9 STEP 2 INTERPOLATE (b AS b + 1) LIMIT 1, 2 BY a LIMIT 5, 10 WITH TIES SETTINGS max_threads = 1, x = {'k': 'v'}, y INTO OUTFILE '/dev/null' TRUNCATE FORMAT JSON SETTINGS z = 1",
    );
  });

  it('nests a parenthesised set operation and keeps a plain one flat', () => {
    expect(roundTrip('SELECT 1 UNION ALL (SELECT 2 UNION ALL SELECT 3) EXCEPT SELECT 4')).toBe(
      'SELECT 1 UNION ALL (SELECT 2 UNION ALL SELECT 3) EXCEPT SELECT 4',
    );
  });

  it('lays a statement out for reading when asked', () => {
    const sql =
      'SELECT a, count() AS c FROM (SELECT a, b FROM t WHERE b > 1) AS s LEFT JOIN u ON s.a = u.a GROUP BY a ORDER BY c DESC LIMIT 10';
    expect(print(parse(sql), { pretty: true })).toBe(
      [
        'SELECT a, count() AS c',
        'FROM (',
        '    SELECT a, b',
        '    FROM t',
        '    WHERE b > 1',
        ') AS s',
        'LEFT JOIN u ON s.a = u.a',
        'GROUP BY a',
        'ORDER BY c DESC',
        'LIMIT 10',
      ].join('\n'),
    );
    expect(withoutSpans(parse(print(parse(sql), { pretty: true })))).toEqual(
      withoutSpans(parse(print(parse(sql)))),
    );
  });

  it('prints an expression on its own', () => {
    expect(print(parseExpression('a + b AS c'))).toBe('a + b AS c');
  });

  it('is idempotent over every statement Noemata generates', () => {
    let checked = 0;
    for (const sql of noemataStatements()) {
      try {
        roundTrip(sql);
        checked++;
      } catch (error) {
        if (!SQLParseError.is(error)) {
          throw error;
        }
      }
    }
    expect(checked).toBe(1599);
  });
});

describe('print LIMIT ranges', () => {
  it('keeps every boundary spelling', () => {
    const forms = [
      'SELECT 1 FROM t LIMIT 5 AFTER status >= 500',
      'SELECT 1 FROM t LIMIT 3 AFTER status >= 500 ALL',
      'SELECT 1 FROM t LIMIT 100 AFTER status >= 500 UNTIL status < 500',
      'SELECT 1 FROM t LIMIT 100 AFTER status >= 500 ALL UNTIL status < 500',
      'SELECT 1 FROM t LIMIT AFTER status >= 500',
      'SELECT 1 FROM t LIMIT UNTIL number >= 3',
      'SELECT 1 FROM t LIMIT 2 UNTIL number >= 3',
      'SELECT 1 FROM t LIMIT 1 BY x LIMIT 3 AFTER c',
      'SELECT 1 FROM t LIMIT 2, 5 AFTER c ALL UNTIL d',
      'SELECT 1 FROM t LIMIT 2, 5 UNTIL c',
      'SELECT 1 FROM t LIMIT 3 WITH TIES AFTER c',
      'SELECT 1 FROM t LIMIT 2, 3 WITH TIES UNTIL c',
      'SELECT 1 FROM t LIMIT 2 AS o, 3 AS n AFTER c AS s ALL UNTIL d AS e',
      'SELECT 1 FROM t LIMIT 3 AS n',
      'SELECT 1 FROM t LIMIT after AS x',
    ];
    expect(forms.map(roundTrip)).toEqual(forms);
  });

  it('writes an offset before the boundary, the only spelling ClickHouse reads', () => {
    expect(roundTrip('SELECT 1 FROM t LIMIT 5 OFFSET 2 AFTER c')).toBe(
      'SELECT 1 FROM t LIMIT 2, 5 AFTER c',
    );
  });

  it('parenthesises a row count that would otherwise open a range', () => {
    // ClickHouse reads a leading `after(` or `until(` call as a range keyword,
    // including when the count expression has an operator, cast or alias.
    const forms = [
      'SELECT 1 FROM t LIMIT (after(2))',
      'SELECT 1 FROM t LIMIT (until(2)), 10',
      'SELECT 1 FROM t LIMIT (after(2) + 1)',
      'SELECT 1 FROM t LIMIT (after(2)::UInt8)',
      'SELECT 1 FROM t LIMIT (after(2) AS x)',
    ];
    expect(forms.map(roundTrip)).toEqual(forms);
    expect(roundTrip('SELECT 1 FROM t LIMIT afterwards(2)')).toBe(
      'SELECT 1 FROM t LIMIT afterwards(2)',
    );
  });

  it('keeps a row count named after or until in front of a FORMAT clause', () => {
    const forms = [
      'SELECT 1 FROM t LIMIT after FORMAT JSON',
      'SELECT 1 FROM t LIMIT until FORMAT TSVRaw',
    ];
    expect(forms.map(roundTrip)).toEqual(forms);
  });
});

describe('print 26.9 expressions', () => {
  it('keeps bracket access to a JSON subcolumn as written', () => {
    // ClickHouse parses `json['k']` as `arrayElement` and resolves it to the
    // subcolumn when the operand is a JSON column. A key holding a dot or a
    // space is reachable this way and not through the dotted spelling.
    const forms = [
      "json['user']['name']",
      "json['release.version']",
      "json['first name']",
      'json.user.name',
    ];
    expect(forms.map(roundTripExpression)).toEqual(forms);
  });

  it('keeps a Time added to or subtracted from a DateTime', () => {
    const forms = [
      "now() + toTime('02:00:00')",
      "toTime('04:00:00') + now()",
      "now64() - toTime64('02:00:00.417', 3)",
    ];
    expect(forms.map(roundTripExpression)).toEqual(forms);
  });
});
