import { expect, it } from 'vitest';
import { createFrameFixture } from '../testing/frame_fixture.ts';

it('excludes .shared contents from frame discovery and updates', async () => {
  const visible = '@frames/services/index.frame.json';
  const hidden = '@frames/services/.shared/workflows/f/w/data/snapshot.frame.json';
  const fixture = await createFrameFixture({
    [visible]: { view: {} },
    [hidden]: { view: {} },
    '@frames/.shared/notes.md': 'internal',
    '@frames/services/readme.md': 'visible',
  });
  const store = fixture.store();
  try {
    const tree = store.getFrameTree();
    expect([...tree.entries.keys()].sort()).toEqual([visible, '@frames/services/readme.md']);
    await fixture.write(hidden, { view: { tables: {} } });
    expect(store.getFrameTree()).toBe(tree);
    await fixture.write(visible, { view: { tables: {} } });
    expect(store.getFrameTree()).not.toBe(tree);
  } finally {
    store.dispose();
  }
});
