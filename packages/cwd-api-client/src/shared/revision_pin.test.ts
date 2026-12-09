import { describe, expect, it } from 'vitest';
import { RevisionPin } from './revision_pin.ts';

describe('RevisionPin', () => {
  it('reads latest until a listing names a revision, and then the revision it moves to', () => {
    const pin = new RevisionPin(() => {});
    expect(pin.selector()).toBe('latest');

    pin.adopt('r1');
    pin.adopt('r0');
    expect(pin.selector()).toEqual({ pinned: { id: 'r1' } });

    pin.move('r2');
    expect(pin.selector()).toEqual({ pinned: { id: 'r2' } });
  });

  it('reports each revision it moves to, once', () => {
    const changes: string[] = [];
    const pin = new RevisionPin((revision) => changes.push(revision));
    pin.adopt('r1');
    pin.adopt('r0');
    pin.move('r1');
    pin.move('r2');
    pin.move('r2');
    expect(changes).toEqual(['r1', 'r2']);
  });
});
