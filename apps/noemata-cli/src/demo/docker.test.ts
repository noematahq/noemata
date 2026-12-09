import { expect, it } from 'vitest';
import { parseMemoryUsage } from './docker.ts';

it('reads the usage half of a docker stats memory column in binary and decimal units', () => {
  expect(parseMemoryUsage('512MiB / 7.654GiB')).toBe(512 * 1024 ** 2);
  expect(parseMemoryUsage('1.5GiB / 7.654GiB')).toBe(1.5 * 1024 ** 3);
  expect(parseMemoryUsage('250kB / 2GB')).toBe(250_000);
  expect(parseMemoryUsage('0B / 0B')).toBe(0);
  expect(parseMemoryUsage('--')).toBe(0);
});
