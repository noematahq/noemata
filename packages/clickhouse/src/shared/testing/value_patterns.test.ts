import { describe, expect, it } from 'vitest';
import { compares, likeInstance, likeRegex, regexInstance } from './value_patterns.ts';

describe('regexInstance', () => {
  it('returns matching examples for supported regular expressions', () => {
    expect({
      group: regexInstance('/worktrees/([^/]+)'),
      uuid: regexInstance('([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'),
      anchored: regexInstance('^Standard_([A-Z]+)[0-9]*(s|ms)?_v(\\d+)$'),
      alternation: regexInstance('^(?:error|warn)$'),
      flags: regexInstance('(?i)error'),
    }).toEqual({
      group: '/worktrees/x',
      uuid: '00000000-0000-0000-0000-000000000000',
      anchored: 'Standard_A_v1',
      alternation: 'error',
      flags: undefined,
    });
  });
});

describe('LIKE patterns', () => {
  it('treats escaped LIKE wildcards as literal characters', () => {
    expect({
      instance: likeInstance('mcp\\_\\_%'),
      matches: likeRegex('mcp\\_\\_%', false).test('mcp__server'),
      escapedMismatch: likeRegex('mcp\\_\\_%', false).test('mcpx_server'),
      insensitive: likeRegex('KAFKA.%', true).test('kafka.consumer'),
    }).toEqual({ instance: 'mcp__x', matches: true, escapedMismatch: false, insensitive: true });
  });
});

describe('compares', () => {
  it('compares numeric text numerically and other text lexicographically', () => {
    expect({
      numbers: compares('less', '9', '10'),
      text: compares('less', 'b', 'a'),
      empty: compares('equals', '', ''),
    }).toEqual({ numbers: true, text: false, empty: true });
  });
});
