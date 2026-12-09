import { describe, expect, it } from 'vitest';
import { parseFenceMeta, serializeFenceMeta } from './fence_meta.ts';

describe('parseFenceMeta', () => {
  it('reads quoted and unquoted string attributes after the language word', () => {
    expect(parseFenceMeta('block title="Checkout p95" frame=services/checkout from="A"')).toEqual({
      title: 'Checkout p95',
      frame: 'services/checkout',
      from: 'A',
    });
  });

  it('reads bare flags as true and `no-` flags as false', () => {
    expect(parseFenceMeta('json no-validate pretty')).toEqual({ validate: false, pretty: true });
  });

  it('keeps every attribute, not just a known set', () => {
    expect(parseFenceMeta('block anything="x" other=y')).toEqual({ anything: 'x', other: 'y' });
  });

  it('unescapes quotes and backslashes in quoted values', () => {
    expect(parseFenceMeta('block title="say \\"hi\\" \\\\ x"')).toEqual({ title: 'say "hi" \\ x' });
  });

  it('is empty for a bare fence (just the language word)', () => {
    expect(parseFenceMeta('block')).toEqual({});
  });
});

describe('serializeFenceMeta', () => {
  it('quotes strings, bares `true`, and `no-`-prefixes `false`', () => {
    expect(serializeFenceMeta({ title: 'T', frame: 'f', pretty: true, validate: false })).toBe(
      ' title="T" frame="f" pretty no-validate',
    );
  });

  it('skips undefined and empty-string values', () => {
    expect(serializeFenceMeta({ title: '', frame: 'f', from: undefined })).toBe(' frame="f"');
    expect(serializeFenceMeta({})).toBe('');
  });

  it('round-trips strings and booleans through parseFenceMeta', () => {
    const meta = { title: 'a "quoted" \\ title', frame: 'services/checkout', validate: false };
    expect(parseFenceMeta(`block${serializeFenceMeta(meta)}`)).toEqual(meta);
  });
});
