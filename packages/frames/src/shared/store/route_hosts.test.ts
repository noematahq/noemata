import { describe, expect, it } from 'vitest';
import { fileFramesIn, routeTrieOf } from './route_hosts.ts';

const TRIE = routeTrieOf([
  '@frames/app/index.frame.json',
  '@frames/app/alerts.workflows.json',
  '@frames/app/k8s/reports.frame.json',
  '@frames/app/k8s/{Cluster}/index.frame.json',
  '@frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json',
  '@frames/app/k8s/{Cluster}/pods/{Pod}/index.page.json',
  '@frames/team.connectors.json',
]);

describe('fileFramesIn', () => {
  it('returns the frames hosting a file, outermost first, skipping folders without a frame', () => {
    expect(
      Object.fromEntries(
        [
          '@frames/app/alerts.workflows.json',
          '@frames/app/k8s/reports.page.json',
          '@frames/app/k8s/{Cluster}/pods/{Pod}/index.page.json',
          '@frames/app/k8s/{Cluster}/pods/{Pod}/README.md',
          '@frames/team.connectors.json',
        ].map((path) => [path, fileFramesIn(TRIE, path).map((frame) => frame.routeId)]),
      ),
    ).toEqual({
      '@frames/app/alerts.workflows.json': ['app'],
      '@frames/app/k8s/reports.page.json': ['app', 'app/k8s/reports'],
      '@frames/app/k8s/{Cluster}/pods/{Pod}/index.page.json': [
        'app',
        'app/k8s/{Cluster}',
        'app/k8s/{Cluster}/pods/{Pod}',
      ],
      '@frames/app/k8s/{Cluster}/pods/{Pod}/README.md': [
        'app',
        'app/k8s/{Cluster}',
        'app/k8s/{Cluster}/pods/{Pod}',
      ],
      '@frames/team.connectors.json': [],
    });
  });
});

describe('routeTrieOf', () => {
  it('routes only the paths a frame store reads', () => {
    const trie = routeTrieOf([
      '@frames/app/index.frame.json',
      '@frames/app/.shared/index.frame.json',
      'README.md',
      'docs/guide.md',
    ]);
    expect(
      fileFramesIn(trie, '@frames/app/.shared/notes.md').map((frame) => frame.routeId),
    ).toEqual(['app']);
  });
});
