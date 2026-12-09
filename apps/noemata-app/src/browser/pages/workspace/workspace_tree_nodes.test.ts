import { describe, expect, it } from 'vitest';
import type { DraftStatusResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublishIssue } from './publish_types.ts';
import {
  highlightedFolders,
  workspaceMarksOf,
  workspaceTreeOf,
  type WorkspaceNode,
} from './workspace_tree_nodes.ts';

const STATUS: DraftStatusResponse = {
  revision: { id: 'r1', generation: 1 },
  changes: [
    { path: '@frames/b/index.page.json', draft: 'h1', revision: 'h0', kind: 'modified' },
    { path: '@frames/gone.page.json', draft: null, revision: 'h0', kind: 'deleted' },
  ],
  conflicts: [{ path: 'workflows/w.json', draft: 'h2', revision: 'h3', kind: 'both-edited' }],
  local: ['@frames/.local/notes.md'],
  behind: [],
  required_version_bump: null,
};

const ISSUES: PublishIssue[] = [
  {
    target: 'b',
    path: '@frames/b/index.page.json',
    severity: 'error',
    message: 'x',
    pointer: null,
    state: null,
  },
  {
    target: 'b',
    path: '@frames/b/index.page.json',
    severity: 'warning',
    message: 'y',
    pointer: null,
    state: null,
  },
];

/** Renders a node as indented lines, so a diff reads like the tree. */
function lines(node: WorkspaceNode, depth = 0): string[] {
  return (node.children ?? []).flatMap((child) => [
    `${'  '.repeat(depth)}${child.label}${child.children === undefined ? '' : '/'}${child.pack ? ` (${child.pack.title})` : ''}`,
    ...lines(child, depth + 1),
  ]);
}

describe('workspaceTreeOf', () => {
  it('lists folders before files, adds deleted draft paths, sorts each group by name, and attaches packs', () => {
    const root = workspaceTreeOf(
      ['@frames/b/index.page.json', '@frames/a.md', '@frames/.local/notes.md', 'README.md'],
      STATUS,
      new Map([
        [
          '@frames/b',
          {
            dir: '@frames/b',
            integrationId: 'b',
            version: '1.0.0',
            title: 'B pack',
            icon: null,
            files: new Set<string>(),
          },
        ],
      ]),
    );
    expect(lines(root)).toEqual([
      '@frames/',
      '  .local/',
      '    notes.md',
      '  b/ (B pack)',
      '    index.page.json',
      '  a.md',
      '  gone.page.json',
      'workflows/',
      '  w.json',
      'README.md',
    ]);
  });
});

describe('workspaceMarksOf', () => {
  it('marks changes, conflicts, local files, findings, and the folders above changes', () => {
    const marks = workspaceMarksOf(STATUS, ISSUES);
    expect(Object.fromEntries([...marks].sort(([a], [b]) => a.localeCompare(b)))).toEqual({
      '@frames': {
        change: null,
        conflict: false,
        highlighted: true,
        local: false,
        errors: 0,
        warnings: 0,
      },
      '@frames/.local/notes.md': {
        change: null,
        conflict: false,
        highlighted: false,
        local: true,
        errors: 0,
        warnings: 0,
      },
      '@frames/b': {
        change: null,
        conflict: false,
        highlighted: true,
        local: false,
        errors: 0,
        warnings: 0,
      },
      '@frames/b/index.page.json': {
        change: 'modified',
        conflict: false,
        highlighted: true,
        local: false,
        errors: 1,
        warnings: 1,
      },
      '@frames/gone.page.json': {
        change: 'deleted',
        conflict: false,
        highlighted: true,
        local: false,
        errors: 0,
        warnings: 0,
      },
      workflows: {
        change: null,
        conflict: false,
        highlighted: true,
        local: false,
        errors: 0,
        warnings: 0,
      },
      'workflows/w.json': {
        change: null,
        conflict: true,
        highlighted: true,
        local: false,
        errors: 0,
        warnings: 0,
      },
    });
  });

  it('lists the highlighted folders from the root down', () => {
    const root = workspaceTreeOf(
      ['@frames/b/index.page.json', '@frames/c/x.md'],
      STATUS,
      new Map(),
    );
    expect(highlightedFolders(root, workspaceMarksOf(STATUS, []))).toEqual([
      '@frames',
      '@frames/b',
      'workflows',
    ]);
  });
});
