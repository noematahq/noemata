import { describe, expect, it } from 'vitest';
import {
  sharedLabelPrefix,
  withoutLabelPrefix,
  withoutSharedLabelPrefix as strip,
} from './shared_label_prefix.ts';

describe('sharedLabelPrefix', () => {
  it('removes shared comma-separated segments', () => {
    expect(
      strip([
        'noemata-otel-demo,otel-demo,astronomy-db-0',
        'noemata-otel-demo,otel-demo,cart-7f9',
        'noemata-otel-demo,otel-demo,cart-7f9',
      ]),
    ).toEqual(['astronomy-db-0', 'cart-7f9', 'cart-7f9']);
  });

  it('removes shared slash-separated segments', () => {
    expect(strip(['k8s/cluster/x/pod/a', 'k8s/cluster/x/node/b'])).toEqual(['pod/a', 'node/b']);
  });

  it('cuts at the last separator inside the common characters', () => {
    expect(strip(['otel-demo,frontend', 'otel-demo,frontend-proxy'])).toEqual([
      'frontend',
      'frontend-proxy',
    ]);
  });

  it('keeps segments split by other characters', () => {
    expect(sharedLabelPrefix(['otel-demo-frontend', 'otel-demo-cart'])).toBe('');
  });

  it('trims whitespace after the separator', () => {
    expect(strip(['a, b', 'a, c'])).toEqual(['b', 'c']);
  });

  it('keeps a value that would become blank', () => {
    expect(strip(['a/b', 'a/b/c'])).toEqual(['b', 'b/c']);
    expect(strip(['a/', 'a/b'])).toEqual(['a/', 'a/b']);
    expect(strip(['a/ ', 'a/b'])).toEqual(['a/ ', 'a/b']);
  });

  it('returns no prefix for fewer than two distinct values', () => {
    expect(sharedLabelPrefix(['a/b'])).toBe('');
    expect(sharedLabelPrefix(['a/b', 'a/b'])).toBe('');
  });

  it('leaves values without the prefix unchanged', () => {
    expect(['a/d', 'x/d', 'a/'].map((value) => withoutLabelPrefix(value, 'a/'))).toEqual([
      'd',
      'x/d',
      'a/',
    ]);
  });
});
