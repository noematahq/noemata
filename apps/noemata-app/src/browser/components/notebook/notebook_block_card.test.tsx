// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import * as Y from 'yjs';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { ElementPanelInput } from '@noemata/frames/shared/blocks/nodes/blocks/panel/panel_element.ts';
import { PanelComponent } from '../elements/panel/panel_component.tsx';
import { PROSE_ISLAND_ATTR } from '../elements/md/prose_styles.ts';
import { NotebookBlockCard } from './notebook_block_card.tsx';

afterEach(() => {
  cleanup();
});

// `chrome: true` is the point of the test — the panel asks for a card
// surface and the notebook cell flattens it away.
const panelProps: ComponentProps<ElementPanelInput> = {
  padding: 'lg',
  gap: 'md',
  overflow: 'scroll',
  chrome: true,
  children: { title: <span>Panel title</span>, body: <span>Panel body</span> },
};

/** The emotion rules targeting this element's hashed classes. */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

function renderCell() {
  const { container } = render(
    <ChakraProvider value={system}>
      <NotebookBlockCard doc={new Y.Doc()} title="Cell title">
        <PanelComponent {...panelProps} />
      </NotebookBlockCard>
    </ChakraProvider>,
  );
  const root = container.querySelector('.chakra-card__root');
  if (!root) {
    throw new Error('card root not rendered');
  }
  return root;
}

describe('NotebookBlockCard', () => {
  it('flattens a panel in the result region — the cell already frames it', () => {
    const css = stylesFor(renderCell());

    // Guard against a vacuous pass: the panel's own styles are still there.
    expect(css).toContain('var(--chakra-spacing-lg)');
    expect(css).not.toContain('var(--chakra-colors-bg-panel)');
    expect(css).not.toContain('border-width');
  });

  it('keeps the flattened panel header and body', () => {
    renderCell();

    expect(screen.getByText('Panel title')).toBeDefined();
    expect(screen.getByText('Panel body')).toBeDefined();
  });

  it('marks the result region a prose island, so the block keeps its own spacing', () => {
    renderCell();

    // A cell in a document renders inside the prose container, whose descendant
    // selectors would otherwise give the block document rhythm.
    const island = screen.getByText('Panel title').closest(`[${PROSE_ISLAND_ATTR}]`);
    expect(island).not.toBeNull();
  });
});
