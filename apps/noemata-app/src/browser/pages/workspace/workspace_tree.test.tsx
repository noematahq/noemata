// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { WorkspaceTree } from './workspace_tree.tsx';
import { workspaceTreeOf } from './workspace_tree_nodes.ts';

afterEach(() => {
  cleanup();
});

const ROOT = workspaceTreeOf(
  ['@frames/a/one.page.json', '@frames/a/two.page.json', '@frames/b/three.page.json', 'notes.md'],
  null,
  new Map(),
);

function renderedLabels(expanded: readonly string[]): string[] {
  const { container } = render(
    <ChakraProvider value={defaultSystem}>
      <WorkspaceTree
        root={ROOT}
        marks={new Map()}
        selected={null}
        expanded={expanded}
        onExpandedChange={() => {}}
        onOpen={() => {}}
      />
    </ChakraProvider>,
  );
  const labels = [
    ...container.querySelectorAll('[data-part="branch-text"], [data-part="item-text"]'),
  ].map((text) => text.textContent);
  cleanup();
  return labels;
}

describe('WorkspaceTree', () => {
  it('renders the entries of expanded folders only', () => {
    expect({
      collapsed: renderedLabels([]),
      framesOpen: renderedLabels(['@frames']),
      folderOpen: renderedLabels(['@frames', '@frames/a']),
    }).toEqual({
      collapsed: ['@frames', 'notes.md'],
      framesOpen: ['@frames', 'a', 'b', 'notes.md'],
      folderOpen: ['@frames', 'a', 'one.page.json', 'two.page.json', 'b', 'notes.md'],
    });
  });

  it('opens a file on selection and on a click of the selected file', async () => {
    const opened: string[] = [];
    const { container } = render(
      <ChakraProvider value={defaultSystem}>
        <WorkspaceTree
          root={ROOT}
          marks={new Map()}
          selected="notes.md"
          expanded={['@frames', '@frames/a']}
          onExpandedChange={() => {}}
          onOpen={(path) => opened.push(path)}
        />
      </ChakraProvider>,
    );
    const item = (label: string) =>
      [...container.querySelectorAll('[data-part="item"]')].find(
        (element) => element.textContent === label,
      );
    fireEvent.click(item('one.page.json')!);
    fireEvent.click(item('notes.md')!);
    await waitFor(() =>
      expect([...opened].sort()).toEqual(['@frames/a/one.page.json', 'notes.md']),
    );
  });
});
