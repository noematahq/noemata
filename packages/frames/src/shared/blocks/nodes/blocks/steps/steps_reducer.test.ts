import { describe, expect, test } from 'vitest';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/steps', () => {
  test('marks steps around the current one and resolves their blocks and edit links', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/steps': {
        current: { '@expr/literal': 1 },
        steps: [
          {
            title: 'Template',
            edit: { frame_id: '+/manage/workflows/new' },
            '@block/text': 'Error-rate alert',
          },
          { title: 'Entry', description: 'Name the entry.', '@block/text': 'Fields' },
          { title: 'Configure', description: 'Set the parameters.' },
        ],
      },
    });

    const props = snapshot.root!.props!;
    const children = props['children'] as Record<string, SnapshotNode>;
    expect({
      type: snapshot.root!.type,
      steps: props['steps'],
      children: Object.fromEntries(Object.entries(children).map(([key, node]) => [key, node.type])),
    }).toEqual({
      type: '@element/steps',
      steps: [
        {
          title: 'Template',
          state: 'done',
          edit: { frame_id: '+/manage/workflows/new' },
        },
        { title: 'Entry', description: 'Name the entry.', state: 'current' },
        { title: 'Configure', description: 'Set the parameters.', state: 'upcoming' },
      ],
      children: { '0': '@element/text', '1': '@element/text' },
    });
    engine.dispose();
  });

  test('leaves out the child blocks of upcoming steps', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/steps': {
        current: 0,
        steps: [
          { title: 'Template', '@block/text': 'Choose' },
          { title: 'Entry', '@block/text': { '@expr/handlebars': 'Entry {{missing}}' } },
        ],
      },
    });

    const children = snapshot.root!.props!['children'] as Record<string, SnapshotNode>;
    expect(Object.keys(children)).toEqual(['0']);
    engine.dispose();
  });

  test('has null children when no shown step has a child block', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/steps': {
        current: 0,
        steps: [{ title: 'Template' }, { title: 'Entry', '@block/text': 'Fields' }],
      },
    });

    expect(snapshot.root!.props!['children']).toBeNull();
    engine.dispose();
  });
});
