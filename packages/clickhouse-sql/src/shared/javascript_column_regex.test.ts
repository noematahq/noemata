import { describe, expect, test } from 'vitest';
import { javascriptColumnRegex } from './javascript_column_regex.ts';

describe('javascriptColumnRegex', () => {
  test.each([
    ['^(counter_|gauge_)', 'counter_cpu', true],
    ['^(counter_|gauge_)', 'other_counter_cpu', false],
    ['(?:cat|dog)[0-9]$', 'a dog3', true],
    ['a.b', 'a b', true],
    ['^a\\.b$', 'a.b', true],
    ['^a\\.b$', 'axb', false],
    ['^[^A-Z]$', 'a', true],
    ['^[^A-Z]$', 'A', false],
    ['^\\w\\d\\s$', 'a1 ', true],
    ['^\\D\\W\\S$', 'a!A', true],
    ['', 'anything', true],
    ['^$', '', true],
  ])('matches %s against %s', (pattern, name, expected) => {
    expect(javascriptColumnRegex(pattern, name)).toBe(expected);
  });

  test.each([
    '(?i)foo',
    '(?s:.)',
    '(?=foo)',
    '(?!foo)',
    '(?<name>foo)',
    '(a)\\1',
    '\\p{L}',
    '\\u0061',
    '\\Qfoo.bar\\E',
    '\\bfoo',
    '\\v',
    '\\a',
    '\\123',
    '[[:alpha:]]',
    '[]',
    '[^]',
    '[a-',
    '[a-z',
    '(',
    ')',
    '\\',
    'a*',
    'a+',
    'a?',
    'a{2}',
    '(a|aa)+$',
    'é',
    '(a|aa)'.repeat(7),
    'a'.repeat(1025),
  ])('declines unsupported syntax or backtracking cost in %s', (pattern) => {
    expect(javascriptColumnRegex(pattern, 'foo')).toBeUndefined();
  });

  test.each(['a\n', 'a\r', 'a\t', 'é', '😀', '\ud800', '\u2028', '\u2029', 'a'.repeat(1025)])(
    'declines names outside the proven input domain: %j',
    (name) => {
      expect(javascriptColumnRegex('^a.$', name)).toBeUndefined();
    },
  );
});
