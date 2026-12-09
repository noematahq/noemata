import { expect, it } from 'vitest';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { upgradeFrameVocabulary } from './files.ts';

const file = (value: unknown, path = '@frames/example.page.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });
const migrate = (value: unknown, path?: string): unknown =>
  JSON.parse(textContents(upgradeFrameVocabulary(file(value, path)).contents));

it('converts nested typed links and frame contexts while preserving literal payloads', () => {
  const literal = { '@block/frame': { id: 'opaque' }, frame_instance: { id: 'opaque' } };
  const before = {
    page: {
      '@block/frame': {
        id: 'services/{name}',
        params: { name: 'api' },
        '@block/table': {
          link: { frame: { id: 'home', params: {} } },
          row_trigger: {
            link: { frame_instance: { id: { '@expr/context': 'FrameId' }, query: { a: 'b' } } },
          },
          from: { '@expr/literal': literal },
        },
      },
    },
  };
  const after = {
    page: {
      '@block/frame': {
        route: 'services/{name}',
        params: { name: 'api' },
        '@block/table': {
          link: { route: { route: 'home', params: {} } },
          row_trigger: {
            link: { frame_id: { frame_id: { '@expr/context': 'FrameId' }, query: { a: 'b' } } },
          },
          from: { '@expr/literal': literal },
        },
      },
    },
  };
  expect(migrate(before)).toEqual(after);
  expect(migrate(after)).toEqual(after);
});

it('converts shorthand link arms, tab items, and context frame references', () => {
  expect(
    migrate({
      page: {
        '@block/context': {
          frame: { instance_id: 'services/api' },
          '@block/tabs': {
            links: {
              items: [{ frame: 'home' }, { frame_instance: { '@expr/context': 'FrameId' } }],
              '@block/link': { frame_instance: { id: 'services/api', '@block/text': 'Open' } },
            },
          },
        },
      },
    }),
  ).toEqual({
    page: {
      '@block/context': {
        frame: { frame_id: 'services/api' },
        '@block/tabs': {
          links: {
            items: [{ route: 'home' }, { frame_id: { '@expr/context': 'FrameId' } }],
            '@block/link': { frame_id: { frame_id: 'services/api', '@block/text': 'Open' } },
          },
        },
      },
    },
  });
});

it('converts detection declarations and template bodies without changing template parameters', () => {
  const before = {
    workflows: { check: { execute: { threshold: { observed_frame: 'services/{name}' } } } },
    templates: {
      workflows: {
        literal: {
          partial: {
            parameters: { observed_frame: 'user parameter' },
            template: { execute: { detect: { extract: { observed_frame: 'hosts/{name}' } } } },
          },
        },
      },
    },
  };
  expect(migrate(before, '@frames/example.workflows.json')).toEqual({
    workflows: { check: { execute: { threshold: { observed_route: 'services/{name}' } } } },
    templates: {
      workflows: {
        literal: {
          partial: {
            parameters: { observed_frame: 'user parameter' },
            template: { execute: { detect: { extract: { observed_route: 'hosts/{name}' } } } },
          },
        },
      },
    },
  });
});

it('converts inline resource-analysis inputs and preserves expression-produced inputs', () => {
  expect(
    migrate({
      page: {
        '@expr/command': {
          'resource/analyze': {
            resources: [{ host: 'services/api', resource: {} }],
            query_executions: [{ route_instance_id: 'a', frame_route_instance_id: 'b' }],
          },
        },
      },
    }),
  ).toEqual({
    page: {
      '@expr/command': {
        'resource/analyze': {
          resources: [{ frame_id: 'services/api', resource: {} }],
          query_executions: [{ frame_id: 'a', query_frame_id: 'b' }],
        },
      },
    },
  });
  const literal = {
    page: {
      '@expr/command': {
        'resource/analyze': { resources: { '@expr/literal': [{ host: 'opaque' }] } },
      },
    },
  };
  expect(migrate(literal)).toEqual(literal);
});

it('refuses conflicting old and new fields', () => {
  expect(() => migrate({ page: { '@block/frame': { id: 'old', route: 'new' } } })).toThrow(
    'both id and route',
  );
});

it('preserves custom SQL, aliases, and literal payloads', () => {
  const input = file({
    page: {
      '@block/table': {
        from: { '@expr/query': { from: 'hosts', select: { as: { Host: 'HostName' } } } },
        row_trigger: {
          link: {
            route: { route: 'hosts/{HostName}', params: { HostName: { '@expr/get': 'Host' } } },
          },
        },
        title: { '@expr/literal': { '@expr/query': 'SELECT Host' } },
      },
    },
  });
  expect(upgradeFrameVocabulary(input)).toEqual(input);
});
