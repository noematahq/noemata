import { describe, expect, it } from 'vitest';
import { classifyPublicationPath } from './classify_publication_path.ts';

describe('classifyPublicationPath', () => {
  it.each([
    // [draft, base, head, outcome]
    ['b', 'b', 'b', 'unchanged'],
    ['l', 'b', 'b', 'publish'],
    ['b', 'b', 'h', 'behind'],
    ['b', 'b', null, 'behind'],
    ['l', 'b', 'l', 'unchanged'],
    ['l', 'b', 'h', { conflict: 'both-edited' }],
    ['l', 'b', null, { conflict: 'edited-locally-deleted-remotely' }],
    ['l', undefined, null, 'publish'],
    ['l', undefined, 'l', 'unchanged'],
    ['l', undefined, 'h', { conflict: 'first-run-divergent' }],
    ['l', null, null, 'publish'],
    ['l', null, 'h', { conflict: 'both-added' }],
    [null, 'b', 'b', 'publish'],
    [null, 'b', null, 'unchanged'],
    [null, 'b', 'h', { conflict: 'deleted-locally-edited-remotely' }],
    [null, undefined, 'h', 'publish'],
    [null, null, null, 'unchanged'],
    [null, null, 'h', 'behind'],
  ] as const)('draft %s, base %s, head %s: %j', (draft, base, head, outcome) => {
    expect(classifyPublicationPath(draft, base, head)).toEqual(outcome);
  });
});
