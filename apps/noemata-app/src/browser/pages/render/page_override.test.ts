import { describe, expect, it } from 'vitest';
import { decodePageOverride } from './page_override.ts';

/**
 * Use `encodePageOverride` from `page_override_injection.ts` to test the same
 * encoded values that `noemata screenshot` sends.
 */
function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

describe('decodePageOverride', () => {
  it('is absent for a missing value', () => {
    expect(decodePageOverride(undefined)).toEqual({ status: 'absent' });
  });

  it('is absent for an empty value', () => {
    expect(decodePageOverride('')).toEqual({ status: 'absent' });
  });

  it('returns a fresh identity when the authored page is selected again', () => {
    expect(decodePageOverride(undefined)).not.toBe(decodePageOverride(undefined));
  });

  it('decodes overlay and virtual page files from the CLI', () => {
    const files = [
      { overlay: { path: '@frames/hub/index.page.overrides.json', text: '{"page":{}}' } },
      { virtual: { path: '@frames/bare.page.json', text: '{"title":"bare","page":{}}' } },
    ];
    expect(files.map((file) => decodePageOverride(encode(file)))).toEqual(
      files.map((file) => ({ status: 'present', file })),
    );
  });

  it('round-trips non-ASCII content', () => {
    const file = {
      virtual: { path: '@frames/bare.page.json', text: '{"@block/md":"héllo — 世界"}' },
    };
    expect(decodePageOverride(encode(file))).toEqual({ status: 'present', file });
  });

  it('reports a value that is not base64url', () => {
    expect(decodePageOverride('!!!not base64!!!')).toEqual({
      status: 'error',
      message: '`page` is not valid base64url.',
    });
  });

  it('reports a decoded value that is not JSON', () => {
    const result = decodePageOverride(Buffer.from('{nope}', 'utf8').toString('base64url'));
    expect(result.status).toBe('error');
  });

  it('reports a value that is not a page file', () => {
    const rejected = [
      // A bare block, which the CLI places in a file before it sends it.
      { '@block/md': 'a' },
      [{ virtual: { path: '@frames/bare.page.json', text: '{}' } }],
      { virtual: { path: '@frames/bare.page.json' } },
      // A frame carries a view, so the override may not replace one.
      { virtual: { path: '@frames/bare.frame.json', text: '{}' } },
      { overlay: { path: '@frames/bare.frame.overrides.json', text: '{}' } },
      { overlay: { path: '@frames/bare.page.json', text: '{}' } },
    ];
    expect(rejected.map((value) => decodePageOverride(encode(value)).status)).toEqual(
      rejected.map(() => 'error'),
    );
  });
});
