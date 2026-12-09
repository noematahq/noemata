import { describe, expect, it } from 'vitest';
import { structuralKey } from './compile/with_entries.ts';
import { view } from './native_form.ts';
import { q } from './query_node.ts';

describe('native forms', () => {
  const equal = q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.number('1'));
  const spelled = q.uncached.native(equal, 'clickhouse');

  it('reads through the wrapper', () => {
    expect(view(spelled)).toBe(equal);
    expect(view(equal)).toBe(equal);
  });

  it('is transparent to a child walk', () => {
    expect(spelled.children()).toEqual([equal]);
  });

  it('is not structure: a spelling never separates two equal bodies', () => {
    expect(structuralKey(spelled)).toBe(structuralKey(equal));
    expect(structuralKey(q.uncached.binary(spelled, { and: {} }, equal))).toBe(
      structuralKey(q.uncached.binary(equal, { and: {} }, equal)),
    );
  });
});
