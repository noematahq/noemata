// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { InstalledPacks } from '../../workspace/use_installed_packs.ts';
import { PublishTree } from './publish_tree.tsx';
import type { PublishChange } from './publish_types.ts';
import type { PackVersionChanges } from './use_pack_versions.ts';

afterEach(() => {
  cleanup();
});

const PACKS: InstalledPacks = new Map([
  [
    '@frames/@acme',
    {
      dir: '@frames/@acme',
      integrationId: 'acme',
      version: '1.1.0',
      title: 'Acme',
      icon: 'database',
      files: new Set(['@frames/@acme/a.page.json']),
    },
  ],
]);

const VERSIONS: PackVersionChanges = new Map([
  [
    '@frames/@acme',
    {
      served: {
        ...PACKS.get('@frames/@acme')!,
        version: '1.0.0',
        files: new Set(['@frames/@acme/a.page.json', '@frames/@acme/old.page.json']),
      },
      draft: '1.1.0',
    },
  ],
]);

/**
 * Renders a version change of the Acme pack, an overlay the user added to the
 * pack, a file outside `@frames/`, and a workspace file.
 */
function renderTree(
  expanded: readonly string[],
  draft: {
    changes: readonly PublishChange[];
    packs: InstalledPacks;
    versions: PackVersionChanges;
  } = {
    changes: [
      { path: '@frames/@acme/.pack.json', kind: 'modified' },
      { path: '@frames/@acme/a.page.json', kind: 'modified' },
      { path: '@frames/@acme/old.page.json', kind: 'deleted' },
      { path: '@frames/@acme/a.page.overrides.json', kind: 'added' },
      { path: 'AGENTS.md', kind: 'modified' },
      { path: '@frames/notes.md', kind: 'modified' },
    ],
    packs: PACKS,
    versions: VERSIONS,
  },
) {
  render(
    <ChakraProvider value={defaultSystem}>
      <PublishTree
        changes={draft.changes}
        objects={[]}
        framesOf={() => []}
        packs={draft.packs}
        versions={draft.versions}
        expanded={new Map(expanded.map((key) => [key, true]))}
        onExpandedChange={() => {}}
        openPath={null}
        selected={new Set()}
        resolving={new Map()}
        renderDiff={() => null}
        onOpen={() => {}}
        onSelect={() => {}}
        onEdit={() => {}}
        onDiscard={() => {}}
        disabled={false}
      />
    </ChakraProvider>,
  );
  const result = {
    closedRows: screen
      .queryAllByRole('button', { expanded: false })
      .map((button) => button.textContent),
    checkboxes: screen
      .getAllByRole('checkbox')
      // Select all is labelled by its text, so only the row checkboxes are listed.
      .flatMap((checkbox) => checkbox.closest('[aria-label]')?.getAttribute('aria-label') ?? []),
    discards: screen
      .queryAllByRole('button', { name: /^Discard changes to/ })
      .map((button) => button.getAttribute('aria-label')),
  };
  cleanup();
  return result;
}

describe('PublishTree', () => {
  it('starts top-level rows closed and shows their counts and version labels', () => {
    expect(renderTree([]).closedRows).toEqual([
      'Acme@frames/@acme1.0.0 → 1.1.04 files',
      'SystemNoemata core and files outside @frames/1 file',
      'Workspace files1 file',
    ]);
  });

  it('discards pack-version files together and leaves other files individually selectable', () => {
    const { checkboxes, discards } = renderTree([
      'pack:@frames/@acme',
      'pack:@frames/@acme#files',
      'system',
      'system#files',
      'pack:',
      'pack:#files',
    ]);
    expect({ checkboxes, discards }).toEqual({
      checkboxes: [
        'Select the changes in Acme',
        'Select Files of the workspace',
        'Select @frames/@acme/a.page.overrides.json',
        'Select the changes in System',
        'Select Files of the workspace',
        'Select AGENTS.md',
        'Select the changes in Workspace files',
        'Select Files of the workspace',
        'Select @frames/notes.md',
      ],
      discards: [
        'Discard changes to @frames/@acme/a.page.overrides.json',
        'Discard changes to AGENTS.md',
        'Discard changes to @frames/notes.md',
      ],
    });
  });

  it('keeps a pack whose manifest the draft deletes, as its published manifest describes it', () => {
    const draft = {
      changes: [
        { path: '@frames/@acme/.pack.json', kind: 'deleted' },
        { path: '@frames/@acme/a.page.json', kind: 'deleted' },
      ] as const,
      packs: new Map(),
      versions: new Map([
        [
          '@frames/@acme',
          { served: { ...PACKS.get('@frames/@acme')!, version: '1.0.0' }, draft: null },
        ],
      ]),
    };
    const { checkboxes, discards } = renderTree(
      ['pack:@frames/@acme', 'pack:@frames/@acme#files'],
      draft,
    );
    expect({ row: renderTree([], draft).closedRows, checkboxes, discards }).toEqual({
      row: ['Acme@frames/@acme1.0.0, removed2 files'],
      checkboxes: ['Select the changes in Acme'],
      discards: [],
    });
  });
});
