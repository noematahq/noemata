import { describe, expect, it } from 'vitest';
import { demoBinaryArch } from './binaries.ts';

describe('demoBinaryArch', () => {
  it('maps the macOS architectures to the release names', () => {
    expect(demoBinaryArch('darwin', 'arm64')).toBe('arm64');
    expect(demoBinaryArch('darwin', 'x64')).toBe('amd64');
  });

  it('refuses other platforms and architectures', () => {
    expect(() => demoBinaryArch('linux', 'x64')).toThrow(/macOS/);
    expect(() => demoBinaryArch('darwin', 'ia32')).toThrow(/ia32/);
  });
});
