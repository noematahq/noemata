import { describe, expect, it } from 'vitest';
import { createFrameFixture } from '../testing/frame_fixture.ts';

const cell = (source: unknown): string => ['```block', JSON.stringify(source), '```'].join('\n');

const CARDS = {
  templates: {
    blocks: {
      summary: { reference: { '@block/use': './shared.templates.json#/block/label' } },
    },
  },
};
const SHARED = { templates: { blocks: { label: { reference: { '@block/text': 'label' } } } } };

describe('FrameStore.resolveNotebookTemplates', () => {
  it('loads referenced templates and nested templates, then updates after an edit', async () => {
    const fixture = await createFrameFixture({
      '@frames/docker/index.frame.json': { view: { tables: {} } },
      '@frames/docker/cards.templates.json': CARDS,
      '@frames/docker/shared.templates.json': SHARED,
      '@frames/docker/notes.md': [
        '# Notes',
        cell({ '@block/use': './cards.templates.json#/block/summary' }),
        // A local ref names a template of the frame the notebook renders in.
        cell({ '@block/use': '#/block/local' }),
        cell({ '@block/use': '@frames/missing.templates.json#/block/x' }),
        '```sql\nSELECT 1\n```',
      ].join('\n\n'),
    });
    const store = fixture.store();

    const templates = await store.resolveNotebookTemplates('@frames/docker/notes.md');
    expect(templates.map((source) => source.fileId)).toEqual([
      '@frames/docker/cards.templates.json',
      '@frames/docker/shared.templates.json',
    ]);

    const revision = store.getRouteRevision('docker/notes.md');
    await fixture.write('@frames/docker/shared.templates.json', {
      templates: { blocks: { label: { reference: { '@block/text': 'changed' } } } },
    });
    expect(store.getRouteRevision('docker/notes.md')).not.toBe(revision);
  });

  it('adds the template files to the dependencies of the notebook route', async () => {
    const fixture = await createFrameFixture({
      '@frames/docker/index.frame.json': { view: { tables: {} } },
      '@frames/docker/cards.templates.json': SHARED,
      '@frames/docker/notes.md': cell({ '@block/use': './cards.templates.json#/block/label' }),
    });
    const store = fixture.store();

    const resolved = await store.resolveRenderable('docker/notes.md');
    expect(resolved.kind).toBe('file');
    const revision = store.getRouteRevision('docker/notes.md');
    await fixture.write('@frames/docker/cards.templates.json', {
      templates: { blocks: { label: { reference: { '@block/text': 'changed' } } } },
    });
    expect(store.getRouteRevision('docker/notes.md')).not.toBe(revision);
  });
});
