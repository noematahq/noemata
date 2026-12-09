import { describe, expect, it } from 'vitest';
import { NODE_COMMAND_RE } from './node_processes.ts';

describe('NODE_COMMAND_RE', () => {
  const matches = [
    'node script.js',
    '/usr/bin/node script.js',
    '/usr/local/bin/node --inspect app.mjs',
    '/usr/bin/nodejs server.js', // Debian-style binary name
    'node20 script.js',
    'node22 --enable-source-maps server.mjs',
    '/opt/node24/bin/node24 worker.js',
    'node-current script.js',
    '   node script.js', // leading whitespace
  ];

  const nonMatches = [
    'nodemon foo.js',
    'nodejsxyz',
    'something-else',
    '/usr/bin/yarn start',
    'python script.py',
    '',
  ];

  // Mildly false-positive: any `node-<suffix>` binary matches because
  // we can't discriminate `node-current` (real) from `node-bin`
  // (third-party wrapper). Listing here documents the trade-off.
  const acceptedFalsePositives = ['/usr/bin/node-bin script.js'];

  for (const cmd of matches) {
    it(`matches: "${cmd}"`, () => {
      expect(NODE_COMMAND_RE.test(cmd)).toBe(true);
    });
  }

  for (const cmd of nonMatches) {
    it(`does not match: "${cmd}"`, () => {
      expect(NODE_COMMAND_RE.test(cmd)).toBe(false);
    });
  }

  for (const cmd of acceptedFalsePositives) {
    it(`accepted false positive: "${cmd}"`, () => {
      expect(NODE_COMMAND_RE.test(cmd)).toBe(true);
    });
  }
});
