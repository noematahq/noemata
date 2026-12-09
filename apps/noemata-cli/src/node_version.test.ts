import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_NODE_RANGE, unsupportedNodeWarning } from './node_version.ts';

describe('unsupportedNodeWarning', () => {
  it('matches the engines range in package.json', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { engines: { node: string } };
    expect(manifest.engines.node).toBe(SUPPORTED_NODE_RANGE);
  });

  it('warns below the supported range only', () => {
    expect(unsupportedNodeWarning('24.15.0')).toBeNull();
    expect(unsupportedNodeWarning('25.1.0')).toBeNull();
    expect(unsupportedNodeWarning('22.22.0')).toBe(
      'Noemata supports Node.js 24.15.0 or newer, and this is Node.js 22.22.0. Some commands may fail or print warnings.',
    );
  });
});
