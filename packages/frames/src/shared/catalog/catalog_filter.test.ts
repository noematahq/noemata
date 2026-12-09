import { expect, test } from 'vitest';
import { catalogFileMatcher, type CatalogFileHost, type CatalogFilter } from './catalog_filter.ts';

/** Each file's host frame; an unbound `{ServiceName}` segment of the frame ID is URL-encoded. */
const FILES: Record<string, CatalogFileHost | null> = {
  '@frames/services/a.workflows.json': host('services'),
  '@frames/services/{ServiceName}/b.workflows.json': host('services/%7BServiceName%7D'),
  '@frames/services/checkout/c.workflows.json': host('services/checkout'),
  '@frames/services/payments/g.workflows.json': host('services/payments'),
  '@frames/services/checkout/api/d.workflows.json': host('services/checkout/api'),
  '@frames/servicesx/e.workflows.json': host('servicesx'),
  '@frames/f.workflows.json': null,
  '@frames/views/logs/h.resources.json': host('views/logs'),
  '@frames/services/+/manage/i.resources.json': host('services/+/manage'),
};

function host(frameId: string): CatalogFileHost {
  return { frameId, frameDocumentId: decodeURIComponent(frameId) };
}

function select(filter: CatalogFilter, imports: ReadonlySet<string> | null = null): string[] {
  const matches = catalogFileMatcher(filter, imports);
  return Object.entries(FILES)
    .filter(([path, host]) => matches(path, () => host))
    .map(([path]) => path.split('/').at(-1)!);
}

test('selects files by path glob and owner route', () => {
  expect({
    all: select({ paths: null, owner: null }),
    glob: select({ paths: ['@frames/services/**'], owner: null }),
    negated: select({ paths: ['@frames/**', '!@frames/services/checkout/**'], owner: null }),
    self: select({
      paths: null,
      owner: { frameId: 'services/checkout', scope: 'self' },
    }),
    subtree: select({
      paths: null,
      owner: { frameId: 'services/checkout', scope: 'subtree' },
    }),
    encoded: select({ paths: null, owner: { frameId: 'services/a%2Fb', scope: 'self' } }),
    services: select({ paths: null, owner: { frameId: 'services', scope: 'subtree' } }),
    root: select({ paths: null, owner: { frameId: '', scope: 'subtree' } }),
    rootSelf: select({ paths: null, owner: { frameId: '', scope: 'self' } }),
  }).toEqual({
    all: [
      'a.workflows.json',
      'b.workflows.json',
      'c.workflows.json',
      'g.workflows.json',
      'd.workflows.json',
      'e.workflows.json',
      'f.workflows.json',
      'h.resources.json',
      'i.resources.json',
    ],
    glob: [
      'a.workflows.json',
      'b.workflows.json',
      'c.workflows.json',
      'g.workflows.json',
      'd.workflows.json',
      'i.resources.json',
    ],
    negated: [
      'a.workflows.json',
      'b.workflows.json',
      'g.workflows.json',
      'e.workflows.json',
      'f.workflows.json',
      'h.resources.json',
      'i.resources.json',
    ],
    self: ['b.workflows.json', 'c.workflows.json'],
    subtree: ['b.workflows.json', 'c.workflows.json', 'd.workflows.json'],
    encoded: ['b.workflows.json'],
    services: [
      'a.workflows.json',
      'b.workflows.json',
      'c.workflows.json',
      'g.workflows.json',
      'd.workflows.json',
      'i.resources.json',
    ],
    root: [
      'a.workflows.json',
      'b.workflows.json',
      'c.workflows.json',
      'g.workflows.json',
      'd.workflows.json',
      'e.workflows.json',
      'f.workflows.json',
      'h.resources.json',
      'i.resources.json',
    ],
    rootSelf: ['f.workflows.json'],
  });
});

test('selects files hosted by the frames the owner imports', () => {
  const imports = new Set(['services/checkout', 'views/logs']);
  expect({
    checkout: select(
      { paths: null, owner: { frameId: 'services/checkout', scope: 'imports' } },
      imports,
    ),
    payments: select(
      { paths: null, owner: { frameId: 'services/payments', scope: 'imports' } },
      new Set(['services/payments', 'services/{ServiceName}']),
    ),
    paths: select(
      { paths: ['@frames/views/**'], owner: { frameId: 'services/checkout', scope: 'imports' } },
      imports,
    ),
  }).toEqual({
    checkout: ['b.workflows.json', 'c.workflows.json', 'd.workflows.json', 'h.resources.json'],
    payments: ['b.workflows.json', 'g.workflows.json'],
    paths: ['h.resources.json'],
  });
  expect(() =>
    catalogFileMatcher({ paths: null, owner: { frameId: 'services', scope: 'imports' } }),
  ).toThrow('imported frames');
});
