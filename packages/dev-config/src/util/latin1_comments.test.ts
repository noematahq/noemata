import { describe, expect, it } from 'vitest';
import { latin1Comments } from './latin1_comments.ts';

describe('latin1Comments', () => {
  it('replaces characters above U+00FF in comments and keeps their length', () => {
    const source = [
      '#!/usr/bin/env node',
      'class A {',
      '  /** One — two → three, café. */',
      '  m() {',
      '    return 1; // emoji 😀',
      '  }',
      '}',
    ].join('\n');

    const rewritten = latin1Comments(source);

    expect(rewritten.split('\n')).toEqual([
      '#!/usr/bin/env node',
      'class A {',
      '  /** One ? two ? three, café. */',
      '  m() {',
      '    return 1; // emoji ??',
      '  }',
      '}',
    ]);
    expect(rewritten.length).toBe(source.length);
  });

  it('leaves regular expressions, strings and tagged templates unchanged', () => {
    const source = 'const a = /…/u, b = String.raw`x—y`, c = "—", d = `—${a}`;\n';

    expect(latin1Comments(source)).toBe(source);
  });

  it('keeps legal comments verbatim', () => {
    const source = [
      '/*! Copyright Łukasz — MIT */',
      '//! Søren → BSD',
      '/** @license Zoë Ł */',
      '/* @preserve 李 */',
      'export const a = 1;',
    ].join('\n');

    expect(latin1Comments(source)).toBe(source);
  });

  it('returns Latin-1 sources without parsing them', () => {
    const source = 'this is not JavaScript, but é is Latin-1';

    expect(latin1Comments(source)).toBe(source);
  });
});
