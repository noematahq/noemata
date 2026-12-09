import { expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { countBoundRootReads } from '../../testing/bound_root_reads.ts';
import { lookupBase } from './lookup_base.ts';

it('reads the base of a lookup through a slot value', () => {
  const lookup = q.template('expression', { map: 'expression' }, ({ map }, tq) =>
    tq.subscript(map, tq.string('key')),
  );
  const node = lookup.bind({ map: q.uncached.ident('Attributes') });
  expect(countBoundRootReads(() => lookupBase(node))).toEqual({
    result: lookupBase(expandInvocations(node)),
    rootReads: 0,
  });
  expect(lookupBase(expandInvocations(node))).toBe('Attributes');
});
