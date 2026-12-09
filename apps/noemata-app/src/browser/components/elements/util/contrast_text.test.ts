import { describe, expect, test } from 'vitest';
import { contrastText, pickInk, type ContrastInks } from './contrast_text.ts';

const INKS: ContrastInks = { fg: '#000000', bg: '#ffffff' };
const asIs = (color: string): string => color;

describe('pickInk', () => {
  test('takes whichever ink contrasts better with the fill', () => {
    expect(pickInk('#4269d0', INKS, asIs)).toBe('#ffffff');
    // A mid-tone yellow: white is further away in plain luminance, but its
    // contrast *ratio* is far worse, so the dark ink wins.
    expect(pickInk('#efb118', INKS, asIs)).toBe('#000000');
  });

  test('returns the caller’s own string, so a theme token stays a token', () => {
    const tokens: ContrastInks = { fg: 'var(--fg)', bg: 'var(--bg)' };
    const resolve = (color: string) =>
      ({ 'var(--fg)': '#000000', 'var(--bg)': '#ffffff' })[color] ?? color;
    expect(pickInk('#efb118', tokens, resolve)).toBe('var(--fg)');
  });

  test('falls back to the knockout when a colour cannot be resolved', () => {
    expect(pickInk(null, INKS, asIs)).toBe('#ffffff');
    expect(pickInk('var(--unset)', INKS, () => null)).toBe('#ffffff');
  });
});

describe('contrastText', () => {
  test('picks black or white by contrast ratio', () => {
    expect(contrastText('#ffffff')).toBe('#000000');
    expect(contrastText('#000000')).toBe('#ffffff');
    expect(contrastText('#efb118')).toBe('#000000');
    expect(contrastText('#4269d0')).toBe('#ffffff');
  });

  test('is null when the colour cannot be parsed, so callers can fall back', () => {
    expect(contrastText('var(--chakra-colors-fg)')).toBeNull();
  });
});
