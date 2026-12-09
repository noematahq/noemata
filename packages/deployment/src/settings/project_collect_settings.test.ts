import { expect, it } from 'vitest';
import { projectCollectSettings } from './project_collect_settings.ts';

it('records the owner, noemata when collect.schema is unset, and the default retention when set', () => {
  expect({
    no_collect: projectCollectSettings(undefined),
    unset: projectCollectSettings({}),
    collector: projectCollectSettings({ schema: { collector: {} } }),
    noemata: projectCollectSettings({ schema: { noemata: {} } }),
    retention: projectCollectSettings({ schema: { noemata: { default_retention: '7d' } } }),
  }).toEqual({
    no_collect: { schema: { owner: 'noemata' } },
    unset: { schema: { owner: 'noemata' } },
    collector: { schema: { owner: 'collector' } },
    noemata: { schema: { owner: 'noemata' } },
    retention: { schema: { owner: 'noemata', default_retention: '7d' } },
  });
});
