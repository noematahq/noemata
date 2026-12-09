import { describe, expect, it } from 'vitest';
import { describeStaleness, isWatchedSource } from './noemata_build.ts';

const T = Date.parse('2026-08-02T12:00:00Z');

describe('describeStaleness', () => {
  it('is current when every source predates the build', () => {
    expect(describeStaleness(T, T - 1_000)).toBeNull();
  });

  it('is current when a source is exactly as old as the build', () => {
    expect(describeStaleness(T, T)).toBeNull();
  });

  it('reports how far behind the build is', () => {
    expect(describeStaleness(T, T + 30_000)).toBe('sources are 30s newer than the build');
  });

  it('reports a missing build', () => {
    expect(describeStaleness(null, T)).toBe('no production build found');
    expect(describeStaleness(null, null)).toBe('no production build found');
  });

  it('trusts a build when no sources were found', () => {
    expect(describeStaleness(T, null)).toBeNull();
  });
});

describe('isWatchedSource', () => {
  it('watches the files that end up in a bundle', () => {
    for (const name of ['index.ts', 'app.tsx', 'theme.css', 'frames.json']) {
      expect(isWatchedSource(name)).toBe(true);
    }
  });

  // `pnpm install` rewrites these on every run, including copies nested inside
  // `src`. Watching them rebuilt the app on nearly every `up`.
  it('ignores generated tsconfig build metadata', () => {
    for (const name of ['tsconfig.json', 'tsconfig.build.json', 'tsconfig.node.json']) {
      expect(isWatchedSource(name)).toBe(false);
    }
  });

  // Roughly a quarter of the watched tree is tests, and nothing a bundle
  // contains imports them, so their mtimes are pure noise.
  it('ignores tests', () => {
    for (const name of ['report.test.ts', 'editor.spec.tsx', 'use_frame.test.tsx']) {
      expect(isWatchedSource(name)).toBe(false);
    }
  });

  it('ignores files that cannot affect a bundle', () => {
    for (const name of ['README.md', 'start.mjs', 'icon.svg']) {
      expect(isWatchedSource(name)).toBe(false);
    }
  });
});
