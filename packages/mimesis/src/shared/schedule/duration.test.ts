import { describe, expect, it } from 'vitest';
import { durationToMs } from './duration.ts';

describe('durationToMs', () => {
  it('parses shorthand strings', () => {
    expect(durationToMs('500ms')).toBe(500);
    expect(durationToMs('30s')).toBe(30_000);
    expect(durationToMs('1m')).toBe(60_000);
    expect(durationToMs('2h')).toBe(7_200_000);
    expect(durationToMs('1d')).toBe(86_400_000);
  });

  it('accepts numbers as ms', () => {
    expect(durationToMs(1234)).toBe(1234);
  });

  it('accepts TimeInterval records', () => {
    expect(durationToMs({ value: 5, unit: 'minutes' })).toBe(300_000);
  });

  it('rejects malformed strings', () => {
    expect(() => durationToMs('soon')).toThrow(/Invalid duration/);
    expect(() => durationToMs('5')).toThrow(/Invalid duration/);
  });
});
