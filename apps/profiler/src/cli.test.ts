import { describe, expect, it } from 'vitest';
import { truncateMiddle } from './cli.ts';

describe('truncateMiddle', () => {
  it('returns the input unchanged when it already fits', () => {
    expect(truncateMiddle('node script.ts', 20)).toBe('node script.ts');
    expect(truncateMiddle('node script.ts', 14)).toBe('node script.ts');
  });

  it('truncates by keeping both ends with an ellipsis between', () => {
    const input = '/usr/local/bin/node /home/user/app/src/very/deep/script.ts --flag';
    const result = truncateMiddle(input, 40);
    expect(result).toHaveLength(40);
    expect(result).toContain('…');
    expect(result.startsWith('/usr/local')).toBe(true);
    expect(result.endsWith('--flag')).toBe(true);
  });

  it('keeps more of the tail than the head', () => {
    const input = 'AAAAAAAAAAAAAAAAAAAA' + 'BBBBBBBBBBBBBBBBBBBB';
    const result = truncateMiddle(input, 11);
    expect(result).toHaveLength(11);
    const [head, tail] = result.split('…');
    expect(head.length).toBeLessThanOrEqual(tail.length);
  });

  it('returns just an ellipsis when maxLen === 1', () => {
    expect(truncateMiddle('whatever', 1)).toBe('…');
  });

  it('returns the input when maxLen <= 0 (invalid budget)', () => {
    expect(truncateMiddle('whatever', 0)).toBe('whatever');
  });

  it('distinguishes processes that differ in the script name even when truncated', () => {
    const a = '/usr/local/bin/node /home/user/app/start.ts --dev';
    const b = '/usr/local/bin/node /home/user/app/worker.ts --dev';
    const ta = truncateMiddle(a, 30);
    const tb = truncateMiddle(b, 30);
    expect(ta).not.toBe(tb);
  });
});
