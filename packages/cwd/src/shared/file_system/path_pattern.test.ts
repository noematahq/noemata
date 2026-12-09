import { describe, expect, it } from 'vitest';
import {
  assertSupportedPathPattern,
  compilePathPattern,
  createMultiPathMatcher,
  createPathMatcher,
  patternCovers,
  patternEnumerationRoot,
  patternsMayIntersect,
} from './path_pattern.ts';
import { PathPatternError } from './path_pattern_errors.ts';

describe('compilePathPattern', () => {
  it('translates the supported subset to a backend-agnostic regex source', () => {
    const serialize = (pattern: string) => {
      const { source, literalPrefix, isLiteral } = compilePathPattern(pattern);
      return { source, literalPrefix, isLiteral };
    };

    expect(
      Object.fromEntries(
        [
          'a.txt',
          'a/b',
          '*.txt',
          '**',
          '**/*',
          '**/*.ts',
          'sub/**',
          '*/**',
          '@frames/**/*.frame.json',
          'a/*/b',
          'foo*bar',
          '?',
          '@frames/services/{ServiceName}/index.frame.json',
          '@frames/services/{ServiceName}/*.json',
        ].map((pattern) => [pattern, serialize(pattern)]),
      ),
    ).toEqual({
      'a.txt': { source: 'a\\.txt', literalPrefix: 'a.txt', isLiteral: true },
      'a/b': { source: 'a/b', literalPrefix: 'a/b', isLiteral: true },
      '*.txt': { source: '[^/]*\\.txt', literalPrefix: '', isLiteral: false },
      '**': { source: '.*', literalPrefix: '', isLiteral: false },
      '**/*': { source: '(?:.*/)?[^/]*', literalPrefix: '', isLiteral: false },
      '**/*.ts': { source: '(?:.*/)?[^/]*\\.ts', literalPrefix: '', isLiteral: false },
      'sub/**': { source: 'sub(?:/.*)?', literalPrefix: 'sub', isLiteral: false },
      '*/**': { source: '[^/]*/.*', literalPrefix: '', isLiteral: false },
      '@frames/**/*.frame.json': {
        source: '@frames/(?:.*/)?[^/]*\\.frame\\.json',
        literalPrefix: '@frames',
        isLiteral: false,
      },
      'a/*/b': { source: 'a/[^/]*/b', literalPrefix: 'a', isLiteral: false },
      'foo*bar': { source: 'foo[^/]*bar', literalPrefix: 'foo', isLiteral: false },
      '?': { source: '[^/]', literalPrefix: '', isLiteral: false },
      // `{`/`}` literalize (escapeRegExp → `\{`/`\}`), so a fully-literal
      // parameterized path is an exact point lookup...
      '@frames/services/{ServiceName}/index.frame.json': {
        source: '@frames/services/\\{ServiceName\\}/index\\.frame\\.json',
        literalPrefix: '@frames/services/{ServiceName}/index.frame.json',
        isLiteral: true,
      },
      // ...and a glob spanning a `{Param}` segment carries the brace into both
      // the regex source and the literal prefix (both CH-String-safe).
      '@frames/services/{ServiceName}/*.json': {
        source: '@frames/services/\\{ServiceName\\}/[^/]*\\.json',
        literalPrefix: '@frames/services/{ServiceName}',
        isLiteral: false,
      },
    });
  });

  it('extracts the literal suffix (trailing run after the last wildcard, leading "/" stripped)', () => {
    const suffix = (pattern: string) => compilePathPattern(pattern).literalSuffix;
    expect(['**/*.ts', '@frames/**/*.frame.json', 'sub/**', 'a/*/b', '*.txt'].map(suffix)).toEqual([
      '.ts',
      '.frame.json',
      '',
      'b',
      '.txt',
    ]);
  });

  it('flags a pattern that matches everything', () => {
    expect(['**', '**/*', '**/**'].map((p) => compilePathPattern(p).matchesEverything)).toEqual([
      true,
      true,
      true,
    ]);
    expect(
      ['*/**', 'sub/**', '**/*.ts'].map((p) => compilePathPattern(p).matchesEverything),
    ).toEqual([false, false, false]);
  });

  it('rejects glob syntax outside the supported subset (classes, groups, backslash escapes)', () => {
    for (const pattern of ['[abc].ts', 'foo(bar)', 'a]b', 'a\\b', 'a\\*']) {
      expect(() => compilePathPattern(pattern), pattern).toThrow(PathPatternError);
    }
  });

  it('literalizes bare "{"/"}" so a glob can span a {Param} frame path', () => {
    const path = '@frames/services/{ServiceName}/index.frame.json';
    // Exact literal, single-segment glob, and cross-segment globstar all match.
    for (const pattern of [
      path,
      '@frames/services/{ServiceName}/*.json',
      '@frames/**/{ServiceName}/**',
      '@frames/services/{ServiceName}/**',
    ]) {
      expect(createPathMatcher({ patterns: [pattern] })(path), pattern).toBe(true);
    }
    // A brace segment is a real constraint, not a wildcard.
    expect(createPathMatcher({ patterns: ['@frames/services/{Other}/**'] })(path)).toBe(false);
  });

  it('rejects brace *expansion* (a comma inside braces) rather than literalizing it', () => {
    for (const pattern of ['a{b,c}', '{a,b}', '@frames/{a,b}/x', 'x/{one,two}.json']) {
      expect(() => compilePathPattern(pattern), pattern).toThrow(PathPatternError);
    }
    // A comma *outside* braces is an ordinary literal character.
    expect(() => compilePathPattern('a,b.txt')).not.toThrow();
    expect(createPathMatcher({ patterns: ['a,b.txt'] })('a,b.txt')).toBe(true);
  });

  it('rejects the empty pattern (picomatch also rejects it)', () => {
    expect(() => compilePathPattern('')).toThrow(PathPatternError);
  });

  it('rejects a leading "!" — negation is a list-level concern', () => {
    expect(() => compilePathPattern('!sub/**')).toThrow(PathPatternError);
    // ...but the boundary validator accepts it.
    expect(() => assertSupportedPathPattern('!sub/**')).not.toThrow();
  });
});

describe('createPathMatcher', () => {
  const seeded = ['a.txt', 'b.json', 'sub/c.txt', 'sub/nested/d.ts', '.hidden/e.txt'];
  const matched = (options: { patterns?: string[]; exclude?: string[] }) =>
    seeded.filter(createPathMatcher(options)).sort();

  it('matches everything when no positive patterns are given', () => {
    expect(matched({})).toEqual([...seeded].sort());
    expect(matched({ patterns: ['**'] })).toEqual([...seeded].sort());
  });

  it('filters by an include pattern (globstar suffix)', () => {
    expect(matched({ patterns: ['**/*.txt'] })).toEqual(['.hidden/e.txt', 'a.txt', 'sub/c.txt']);
  });

  it('honours "!" exclusions', () => {
    expect(matched({ patterns: ['**/*', '!sub/**'] })).toEqual([
      '.hidden/e.txt',
      'a.txt',
      'b.json',
    ]);
  });

  it('honours a separate exclude list', () => {
    expect(matched({ patterns: ['**/*.txt'], exclude: ['.hidden/**'] })).toEqual([
      'a.txt',
      'sub/c.txt',
    ]);
  });

  it('matches an exact literal path', () => {
    expect(matched({ patterns: ['a.txt'] })).toEqual(['a.txt']);
  });

  it('treats `*` as a single-segment wildcard that does not cross "/"', () => {
    expect(matched({ patterns: ['*.txt'] })).toEqual(['a.txt']);
    expect(matched({ patterns: ['sub/*'] })).toEqual(['sub/c.txt']);
  });

  it('matches dot-prefixed files under a wildcard (dot:true)', () => {
    expect(matched({ patterns: ['**/*'] })).toContain('.hidden/e.txt');
    expect(createPathMatcher({ patterns: ['**/*.txt'] })('.config/.env.txt')).toBe(true);
  });
});

describe('createMultiPathMatcher', () => {
  // An item carries two representations — e.g. a frame's route and its file path.
  const id = 'services/checkout';
  const path = '@frames/services/checkout.frame.json';

  it('includes when a positive pattern matches any representation', () => {
    expect(createMultiPathMatcher({ patterns: ['services/**'] })([id, path])).toBe(true);
    expect(createMultiPathMatcher({ patterns: ['**/*.frame.json'] })([id, path])).toBe(true);
    expect(createMultiPathMatcher({ patterns: ['services/checkout'] })([id, path])).toBe(true);
    expect(createMultiPathMatcher({ patterns: ['hosts/**'] })([id, path])).toBe(false);
  });

  it('matches everything when no positive patterns are given', () => {
    expect(createMultiPathMatcher({})([id, path])).toBe(true);
  });

  it('excludes when a negation matches any representation, even if another matches a positive', () => {
    // The negation hits the path form while the positive hits the id form: still excluded.
    expect(
      createMultiPathMatcher({ patterns: ['services/**', '!**/*.frame.json'] })([id, path]),
    ).toBe(false);
  });
});

describe('patternEnumerationRoot', () => {
  it('derives the shared literal directory that must contain every match', () => {
    const cases: [string[], string][] = [
      // A wildcard segment matches only below the literal directory above it.
      [['.shared/workflows/runs/run-1/steps/*'], '.shared/workflows/runs/run-1/steps'],
      [['.shared/workflows/runs/*/meta.json'], '.shared/workflows/runs'],
      [['@frames/**/*.frame.json'], '@frames'],
      [['a/**/z.json'], 'a'],
      // A pure literal names a file; its directory contains it.
      [['a/b/c.json'], 'a/b'],
      // A trailing globstar can match the preceding literal path itself as a
      // file (`a/b/**` matches `a/b`), so one more segment is dropped.
      [['a/b/**'], 'a'],
      [['a/**'], ''],
      // Leading wildcards and bare names are unbounded.
      [['*.json'], ''],
      [['**'], ''],
      [['top.json'], ''],
      // Multiple positives intersect to their common leading segments.
      [['a/b/*.json', 'a/c/*.json'], 'a'],
      [['a/b/*.json', 'z/*.json'], ''],
      // Negations and excludes never widen or narrow the root.
      [['a/b/*.json', '!a/b/secret.json'], 'a/b'],
    ];
    expect(
      cases.map(([patterns]) => ({ patterns, root: patternEnumerationRoot({ patterns }) })),
    ).toEqual(cases.map(([patterns, root]) => ({ patterns, root })));
  });

  it('is unbounded without positive patterns', () => {
    expect(patternEnumerationRoot({})).toBe('');
    expect(patternEnumerationRoot({ patterns: [], exclude: ['a/**'] })).toBe('');
    expect(patternEnumerationRoot({ patterns: ['!a/**'] })).toBe('');
  });

  it('stays sound against the matcher: every match starts inside the root', () => {
    const patterns = [
      '.shared/workflows/runs/run-1/steps/*',
      '@frames/**/*.frame.json',
      'a/b/**',
      'a/b/*.json',
      'a/b/c.json',
      'sched-*/x.json',
    ];
    const candidates = [
      'a',
      'a/b',
      'a/b/c.json',
      'a/b/d/e.arrow',
      '@frames/x.frame.json',
      '@frames/d/y.frame.json',
      '.shared/workflows/runs/run-1/steps/0000.arrow',
      '.shared/workflows/runs/run-2/steps/0000.arrow',
      'sched-1/x.json',
    ];
    for (const pattern of patterns) {
      const root = patternEnumerationRoot({ patterns: [pattern] });
      const matches = createPathMatcher({ patterns: [pattern] });
      for (const candidate of candidates.filter(matches)) {
        expect(
          root === '' || candidate === root || candidate.startsWith(`${root}/`),
          `${candidate} must sit under root "${root}" of ${pattern}`,
        ).toBe(true);
      }
    }
  });
});

describe('patternsMayIntersect', () => {
  it('tells apart patterns that share a path from patterns that cannot', () => {
    const cases: [string, string, boolean][] = [
      ['**/.shared/workflows/*/*/schedule.json', '**/.shared/workflows/*/*/state*', false],
      ['**/.shared/workflows/*/*/schedule.json', '**/.shared/workflows/*/*/*.json', true],
      ['.shared/deployment/head.json', '.shared/deployment/revisions/*.json', false],
      ['.shared/deployment/head.json', '**/head.json', true],
      ['.shared/deployment/head.json', '**/*', true],
      ['**/*', '@frames/**', true],
      ['@frames/**', 'notes.md', false],
      ['@frames/**', '@frames', true],
      ['@frames/*.frame.json', '@frames/a/b.frame.json', false],
      ['@frames/*.frame.json', '**/b.frame.json', true],
      ['a/b/c', 'a/b', false],
      ['**/x', 'y/**', true],
      ['**', '.data/tracked.json', true],
    ];
    expect(cases.map(([a, b]) => [a, b, patternsMayIntersect(a, b)])).toEqual(cases);
    // Symmetric.
    expect(cases.map(([a, b]) => [a, b, patternsMayIntersect(b, a)])).toEqual(cases);
  });

  it('answers true for a globstar it cannot reason about', () => {
    expect(patternsMayIntersect('a/**/b', 'c')).toBe(true);
  });
});

describe('patternCovers', () => {
  it('tells when every path of a pattern also matches the cover', () => {
    const cases: [string, string, boolean][] = [
      ['**/*.shared/**', '.shared/deployment/head.json', true],
      ['**/*.shared/**', '.shared/deployment/revisions/*.json', true],
      ['**/*.shared/**', '**/.shared/workflows/*/*/state*', true],
      ['**/*.shared/**', '@frames/**', false],
      ['**/*.shared/**', '**/*', false],
      ['**/*', '**/.shared/workflows/*/*/runs/**', true],
      ['**', '.shared/schema/**', true],
      ['.data', '.data/tracked.json', false],
      ['.data/**', '.data/tracked.json', true],
      ['**/*.local.*', '**/*.local', false],
      ['**/*.local.*', 'notes.local.md', true],
      ['a/*', 'a/b', true],
      ['a/*', 'a/*/c', false],
      ['a/**/b', 'a/x/b', false],
      ['a/*/**', 'a/b', false],
      ['a/*/**', 'a/b/**', false],
      ['a/*/**', 'a/*/c', true],
      ['a/*/**', 'a/*/*/**', true],
    ];
    expect(
      cases.map(([cover, pattern]) => [cover, pattern, patternCovers(cover, pattern)]),
    ).toEqual(cases);
  });
});
