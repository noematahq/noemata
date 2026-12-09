import picomatch from 'picomatch';
import { describe, expect, it } from 'vitest';
import { createPathMatcher, patternCovers, patternsMayIntersect } from './path_pattern.ts';

/**
 * Oracle test: our compiler must agree with `picomatch(pattern, { dot: true })`
 * for every supported pattern over _normalized_ paths (no `.`/`..`/empty
 * segments — which the file store never stores). picomatch's dot-segment guards
 * compile to lookarounds RE2 cannot run; we intentionally drop them, and this
 * pins that the drop is observationally invisible for the keys we actually hold.
 *
 * picomatch is a dev-only dependency kept solely as this oracle; nothing matches
 * with it at runtime.
 *
 * Brace patterns are deliberately absent here: picomatch *expands* `{a,b}`,
 * whereas our compiler treats `{`/`}` as literal (and rejects comma-braces), so
 * picomatch is not a valid oracle for them. That divergence is pinned by the
 * explicit brace tests in `path_pattern.test.ts` instead.
 */

const PATTERNS = [
  // Real patterns authored across the repo.
  '**',
  '**/*',
  '**/*.ts',
  '**/*.json',
  '**/*.tmp',
  '*.txt',
  'a.txt',
  'sub/**',
  '@frames/**',
  '@frames/**/*.frame.json',
  '.noemata/**',
  // Synthetic shapes exercising every token in the subset.
  '?',
  'a?c.ts',
  'foo*bar',
  'a/*/b',
  'a/**/b',
  'src/**/*.test.ts',
  'a/b/c',
  '*',
  '*/x',
  // Globstar-after-wildcard shapes the first pass got wrong.
  '*/**',
  'a/*/**',
  '**/**',
  '**/',
];

const PATHS = [
  'a.txt',
  'b.json',
  'sub/c.txt',
  'sub/nested/d.ts',
  '.hidden/e.txt',
  '@frames/a.frame.json',
  '@frames/group/b.frame.json',
  '@frames/a.json',
  '.noemata/HEAD',
  'src/x/y/z.test.ts',
  'src/x.test.ts',
  'a/b/c',
  'a/b',
  'a/x/b',
  'abc.ts',
  'axc.ts',
  'foobar',
  'foo/bar',
  'x',
  'x/y',
  'deeply/nested/path/file.ts',
  // Single-segment + dotfile paths (stress `*/**` and dot:true).
  'foo',
  '.gitignore',
  '.config/settings.json',
  'a/.dot/c',
];

describe('path_pattern matches picomatch over normalized paths', () => {
  it.each(PATTERNS)('pattern %j', (pattern) => {
    const ours = createPathMatcher({ patterns: [pattern] });
    const oracle = picomatch(pattern, { dot: true });
    const disagreements = PATHS.filter((path) => ours(path) !== oracle(path)).map((path) => ({
      path,
      ours: ours(path),
      picomatch: oracle(path),
    }));
    expect(disagreements).toEqual([]);
  });
});

/** File-store area and scope patterns, and the shapes whose trailing globstar needs one more segment. */
const SCOPE_PATTERNS = [
  ...PATTERNS,
  '**/.shared/**',
  '**/*.shared/**',
  '**/*.shared',
  '**/.shared/workflows/*/*/state*',
  '**/.shared/workflows/*/*/runs/**',
  '**/.shared/workflows/*/*/schedule.json',
  '.shared/schema/**',
  '.shared/deployment/head.json',
  '.shared/deployment/revisions/*.json',
  '.shared/deployment/*/**',
  '.shared/deployment/revisions/*/**',
  '**/.local/**',
  '.local/*/**',
];

const SCOPE_PATHS = [
  ...PATHS,
  '.shared/schema/version.json',
  '.shared/deployment/head.json',
  '.shared/deployment/revisions/r1.json',
  '.shared/workflows/checks/errors/state-1.txt',
  '.shared/workflows/checks/errors/schedule.json',
  '.shared/workflows/checks/errors/runs/run-1.json',
  '@frames/.shared/workflows/checks/errors/state-1.txt',
  'chat.shared',
  'notes.shared/today.md',
  '.local/notes.md',
  '.local/ben/check.json',
];

describe('patternsMayIntersect and patternCovers agree with the compiled matcher', () => {
  const matchers = new Map(
    SCOPE_PATTERNS.map((pattern) => [pattern, createPathMatcher({ patterns: [pattern] })]),
  );
  const pairs = SCOPE_PATTERNS.flatMap((a) => SCOPE_PATTERNS.map((b) => [a, b] as const));
  const matching = (pattern: string) => SCOPE_PATHS.filter(matchers.get(pattern)!);

  it('answers false only for patterns that share no path', () => {
    const wrong = pairs
      .filter(([a, b]) => !patternsMayIntersect(a, b))
      .flatMap(([a, b]) =>
        matching(a)
          .filter(matchers.get(b)!)
          .map((path) => ({ a, b, path })),
      );
    expect(wrong).toEqual([]);
  });

  it('answers true only when every path of the pattern matches the cover', () => {
    const wrong = pairs
      .filter(([cover, pattern]) => patternCovers(cover, pattern))
      .flatMap(([cover, pattern]) =>
        matching(pattern)
          .filter((path) => !matchers.get(cover)!(path))
          .map((path) => ({ cover, pattern, path })),
      );
    expect(wrong).toEqual([]);
  });
});
