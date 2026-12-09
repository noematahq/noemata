import { describe, expect, it } from 'vitest';
import { compilePathFilterSql } from './compile_path_filter_sql.ts';
import { InvalidPathFilterParameterPrefixError } from './path_filter_errors.ts';

describe('compilePathFilterSql', () => {
  it('returns null when patterns impose no constraint', () => {
    expect(compilePathFilterSql({})).toBeNull();
    expect(compilePathFilterSql({ patterns: [] })).toBeNull();
    expect(compilePathFilterSql({ patterns: ['**'] })).toBeNull();
    expect(compilePathFilterSql({ patterns: ['**/*'] })).toBeNull();
  });

  it('compiles a literal pattern to a primary-key point lookup', () => {
    expect(compilePathFilterSql({ patterns: ['a.txt'] })).toEqual({
      sql: '(path = {pf0:String})',
      parameters: { pf0: 'a.txt' },
    });
  });

  it('assigns separate bindings when composing predicates and preserves literal values', () => {
    const patterns = ["@frames/{pf0:String}/owner's.json"];
    const predicates = [0, 1].map((index) =>
      compilePathFilterSql({
        patterns,
        exclude: ['private.json'],
        parameterPrefix: `area${index}_`,
      }),
    );
    expect(predicates).toEqual([
      {
        sql: '(path = {area0_pf0:String}) AND NOT (path = {area0_pf1:String})',
        parameters: { area0_pf0: patterns[0], area0_pf1: 'private.json' },
      },
      {
        sql: '(path = {area1_pf0:String}) AND NOT (path = {area1_pf1:String})',
        parameters: { area1_pf0: patterns[0], area1_pf1: 'private.json' },
      },
    ]);
  });

  it.each(['x:String} OR 1=1 /*', 'area-1_', '1area_', 'area\n'])(
    'rejects an invalid binding namespace %j',
    (parameterPrefix) => {
      expect(() => compilePathFilterSql({ patterns: ['**'], parameterPrefix })).toThrow(
        InvalidPathFilterParameterPrefixError,
      );
    },
  );

  it('adds an endsWith pre-filter for a suffix glob (no prefix hint)', () => {
    expect(compilePathFilterSql({ patterns: ['**/*.ts'] })).toEqual({
      sql: '((endsWith(path, {pf0:String}) AND match(path, {pf1:String})))',
      parameters: { pf0: '.ts', pf1: '^(?:(?:.*/)?[^/]*\\.ts)$' },
    });
  });

  it('pairs a literal prefix with the match for primary-key pruning', () => {
    expect(compilePathFilterSql({ patterns: ['@frames/**'] })).toEqual({
      sql: '((startsWith(path, {pf0:String}) AND match(path, {pf1:String})))',
      parameters: { pf0: '@frames', pf1: '^(?:@frames(?:/.*)?)$' },
    });
  });

  it('emits prefix and suffix hints for a scoped suffix glob', () => {
    expect(compilePathFilterSql({ patterns: ['@frames/**/*.frame.json'] })).toEqual({
      sql: '((startsWith(path, {pf0:String}) AND endsWith(path, {pf1:String}) AND match(path, {pf2:String})))',
      parameters: {
        pf0: '@frames',
        pf1: '.frame.json',
        pf2: '^(?:@frames/(?:.*/)?[^/]*\\.frame\\.json)$',
      },
    });
  });

  it('carries a literal {Param} segment into the point lookup', () => {
    expect(
      compilePathFilterSql({ patterns: ['@frames/services/{ServiceName}/index.frame.json'] }),
    ).toEqual({
      sql: '(path = {pf0:String})',
      parameters: { pf0: '@frames/services/{ServiceName}/index.frame.json' },
    });
  });

  it('carries braces into the prefix hint and the match regex for a {Param} glob', () => {
    // The `{ServiceName}` brace rides literally in the startsWith prefix (a raw
    // path substring) and as `\{`/`\}` in the RE2 source — both verified
    // byte-transparent through ClickHouse String-parameter binding.
    expect(compilePathFilterSql({ patterns: ['@frames/services/{ServiceName}/**'] })).toEqual({
      sql: '((startsWith(path, {pf0:String}) AND match(path, {pf1:String})))',
      parameters: {
        pf0: '@frames/services/{ServiceName}',
        pf1: '^(?:@frames/services/\\{ServiceName\\}(?:/.*)?)$',
      },
    });
  });

  it('ORs positives and AND-NOTs negations + excludes', () => {
    expect(
      compilePathFilterSql({ patterns: ['@frames/**', 'a.txt', '!@frames/internal/**'] }),
    ).toEqual({
      sql:
        '((startsWith(path, {pf0:String}) AND match(path, {pf1:String})) OR path = {pf2:String})' +
        ' AND NOT ((startsWith(path, {pf3:String}) AND match(path, {pf4:String})))',
      parameters: {
        pf0: '@frames',
        pf1: '^(?:@frames(?:/.*)?)$',
        pf2: 'a.txt',
        pf3: '@frames/internal',
        pf4: '^(?:@frames/internal(?:/.*)?)$',
      },
    });
  });

  it('treats a "**" positive as unconstrained but keeps the negation', () => {
    expect(compilePathFilterSql({ patterns: ['**/*', '!sub/**'] })).toEqual({
      sql: 'NOT ((startsWith(path, {pf0:String}) AND match(path, {pf1:String})))',
      parameters: { pf0: 'sub', pf1: '^(?:sub(?:/.*)?)$' },
    });
  });
});
