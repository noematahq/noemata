import { describe, expect, it } from 'vitest';
import { fileFramesIn, routeTrieOf } from '@noemata/frames/shared/store/route_hosts.ts';
import { publishFramesOf } from './publish_frames.ts';
import {
  openKeysOf,
  publishTreeOf,
  type PublishFrameNode,
  type PublishObjectRow,
  type PublishPackNode,
  versionBadgeOf,
  versionLabelOf,
} from './publish_tree_nodes.ts';

function object(path: string, name: string): PublishObjectRow {
  return {
    ref: `${path}#${name}`,
    path,
    name,
    kind: 'modified',
    served_key: 'a',
    proposed_key: 'b',
    definitions: null,
    changed_by: [],
    objectKind: 'workflows',
  };
}

/** Renders frame groups and child frames as indented lines. */
function serialize(frame: PublishFrameNode, indent = ''): string[] {
  return [
    ...frame.groups.flatMap((group) =>
      'objects' in group
        ? [
            `${indent}${group.objects.kind}`,
            ...group.objects.rows.map((row) => `${indent}  #${row.name}`),
          ]
        : [
            `${indent}files`,
            ...group.files.rows.map((row) => `${indent}  ${row.name} ${row.change.kind}`),
          ],
    ),
    ...frame.frames.flatMap((child) => [
      `${indent}${child.name}/ [${child.paths.join(', ')}]`,
      ...serialize(child, `${indent}  `),
    ]),
  ];
}

/** Renders each pack node's title above its content. */
function serializePacks(nodes: readonly PublishPackNode[]): string[] {
  return nodes.flatMap((node) => [
    `${'integration' in node.owner ? node.owner.integration.pack.title : `(${Object.keys(node.owner)[0]})`} [${node.content.paths.join(', ')}]`,
    ...serialize(node.content, '  '),
  ]);
}

const TRIE = routeTrieOf([
  '@frames/app/index.frame.json',
  '@frames/app/k8s/index.frame.json',
  '@frames/app/k8s/{Cluster}/index.frame.json',
  '@frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json',
  '@frames/app/hosts/index.frame.json',
]);

const frames = (path: string) => fileFramesIn(TRIE, path);

const FRAMES_OF = publishFramesOf(frames, frames);

describe('publishTreeOf', () => {
  const tree = publishTreeOf(
    [
      { path: '@frames/app/index.page.json', kind: 'modified' },
      { path: '@frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json', kind: 'added' },
      { path: '@frames/app/hosts/index.page.json', kind: 'deleted' },
      { path: 'README.md', kind: 'modified' },
    ],
    [
      object('@frames/app/alerts.workflows.json', 'latency'),
      object('@frames/app/alerts.workflows.json', 'errors'),
    ],
    FRAMES_OF,
    new Map(),
    new Map(),
  );

  it('groups changes by owner and host frame, merging empty frames with their only child', () => {
    expect(serializePacks(tree)).toEqual([
      '(system) [README.md]',
      '  files',
      '    README.md modified',
      '(workspace) [@frames/app/hosts/index.page.json, @frames/app/index.page.json, @frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json]',
      '  app/ [@frames/app/hosts/index.page.json, @frames/app/index.page.json, @frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json]',
      '    workflows',
      '      #errors',
      '      #latency',
      '    files',
      '      index.page.json modified',
      '    hosts/ [@frames/app/hosts/index.page.json]',
      '      files',
      '        index.page.json deleted',
      '    k8s/{Cluster}/pods/{Pod}/ [@frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json]',
      '      files',
      '        index.frame.json added',
    ]);
  });

  it('lists the rows to open to show a file', () => {
    expect(openKeysOf(tree, '@frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json')).toEqual([
      'pack:',
      'frame:app',
      'frame:app/k8s/{Cluster}/pods/{Pod}',
      'frame:app/k8s/{Cluster}/pods/{Pod}#files',
    ]);
  });
});

describe('publishTreeOf with packs', () => {
  const packs = new Map(
    [
      { dir: '@frames/app', integrationId: 'app', title: 'App', icon: 'box' },
      { dir: '@frames/zeta', integrationId: 'zeta', title: 'Zeta', icon: null },
    ].map((pack) => [pack.dir, { ...pack, version: '1.0.0', files: new Set<string>() }]),
  );
  const tree = publishTreeOf(
    [
      { path: '@frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json', kind: 'added' },
      { path: '@frames/app/hosts/index.page.json', kind: 'deleted' },
      { path: '@frames/zeta/notes.md', kind: 'modified' },
      { path: 'README.md', kind: 'modified' },
    ],
    [],
    FRAMES_OF,
    packs,
    new Map(),
  );

  it('lists packs by title, merges the frame at the pack folder into the pack, and lists other files last', () => {
    expect(serializePacks(tree)).toEqual([
      'App [@frames/app/hosts/index.page.json, @frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json]',
      '  hosts/ [@frames/app/hosts/index.page.json]',
      '    files',
      '      index.page.json deleted',
      '  k8s/{Cluster}/pods/{Pod}/ [@frames/app/k8s/{Cluster}/pods/{Pod}/index.frame.json]',
      '    files',
      '      index.frame.json added',
      'Zeta [@frames/zeta/notes.md]',
      '  files',
      '    @frames/zeta/notes.md modified',
      '(system) [README.md]',
      '  files',
      '    README.md modified',
    ]);
  });

  it('opens the pack row above a file', () => {
    expect(openKeysOf(tree, '@frames/app/hosts/index.page.json')).toEqual([
      'pack:@frames/app',
      'frame:app/hosts',
      'frame:app/hosts#files',
    ]);
  });
});

/** A pack version change, with the published manifest in `served` when valid. */
function versionChange({ served, draft }: { served: string | null; draft: string | null }) {
  return {
    served:
      served === null
        ? null
        : {
            dir: '@frames/acme',
            integrationId: 'acme',
            version: served,
            title: null,
            icon: null,
            files: new Set<string>(),
          },
    draft,
  };
}

describe('versionLabelOf', () => {
  it('describes upgrades, rebuilds, new packs, and removed packs', () => {
    expect(
      [
        { served: '1.0.0', draft: '1.1.0' },
        { served: '1.0.0', draft: '1.0.0' },
        { served: null, draft: '1.0.0' },
        { served: '1.0.0', draft: null },
        { served: null, draft: null },
      ].map((change) => versionLabelOf(versionChange(change))),
    ).toEqual(['1.0.0 → 1.1.0', '1.0.0, rebuilt', 'new, 1.0.0', '1.0.0, removed', null]);
  });
});

describe('versionBadgeOf', () => {
  it('uses the palette of an added file for a new pack and of a deleted file for a removed pack', () => {
    expect(
      [
        { served: null, draft: '1.0.0' },
        { served: '1.0.0', draft: '1.1.0' },
        { served: '1.0.0', draft: null },
      ].map((change) => versionBadgeOf(versionChange(change))?.palette),
    ).toEqual(['green', 'blue', 'red']);
  });
});
