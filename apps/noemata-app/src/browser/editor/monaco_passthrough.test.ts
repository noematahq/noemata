import { describe, expect, it } from 'vitest';
import type * as Monaco from 'monaco-editor';
import { toMonacoKeybinding } from './monaco_passthrough.ts';

/**
 * Minimal stand-in for the slice of the Monaco namespace the translation reads.
 * Values are arbitrary but distinct so the composed result is unambiguous.
 */
const monaco = {
  KeyCode: { KeyL: 50, KeyK: 49, KeyW: 56, Digit1: 22 },
  KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
} as unknown as Pick<typeof Monaco, 'KeyCode' | 'KeyMod'>;

describe('toMonacoKeybinding', () => {
  it('packs the key code with no modifiers', () => {
    expect(toMonacoKeybinding(monaco, { key: 'l' })).toBe(50);
  });

  it('ORs each modifier bit onto the key code', () => {
    expect(toMonacoKeybinding(monaco, { key: 'l', meta: true })).toBe(2048 | 50);
    expect(toMonacoKeybinding(monaco, { key: 'w', meta: true, alt: true })).toBe(2048 | 512 | 56);
    expect(toMonacoKeybinding(monaco, { key: 'k', meta: true, shift: true })).toBe(
      2048 | 1024 | 49,
    );
  });

  it('is case-insensitive on the key', () => {
    expect(toMonacoKeybinding(monaco, { key: 'L', meta: true })).toBe(2048 | 50);
  });

  it('maps digit keys', () => {
    expect(toMonacoKeybinding(monaco, { key: '1', meta: true })).toBe(2048 | 22);
  });

  it('returns undefined for keys with no Monaco mapping', () => {
    expect(toMonacoKeybinding(monaco, { key: '/', meta: true })).toBeUndefined();
    expect(toMonacoKeybinding(monaco, { key: 'Enter' })).toBeUndefined();
  });
});
