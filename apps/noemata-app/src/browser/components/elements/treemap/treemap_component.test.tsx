// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import type { ElementTreemapInput } from '@noemata/frames/shared/blocks/nodes/blocks/treemap/treemap_element.ts';
import { TreemapComponent } from './treemap_component.tsx';

afterEach(() => {
  cleanup();
});

const ROOT: HierarchyNode = {
  id: 'root',
  name: 'root',
  value: 0,
  children: [
    { id: 'root/logs', name: 'logs', value: 60 },
    { id: 'root/traces', name: 'traces', value: 40 },
  ],
};

function renderTreemap(props: Partial<ComponentProps<ElementTreemapInput>> = {}) {
  const { container } = render(
    <ChakraProvider value={system}>
      <TreemapComponent root={ROOT} hasColorColumn={false} {...props} />
    </ChakraProvider>,
  );
  const root = container.firstElementChild;
  const body = root?.lastElementChild;
  if (!root || !body) {
    throw new Error('treemap not rendered');
  }
  return { root, body };
}

/** The emotion rules targeting this element's hashed classes. */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

/**
 * Sizing contract: the map fills exactly the height its container grants and
 * falls back to an intrinsic height only where the container has none. A
 * `min-height` floor anywhere in the chain breaks the first half — it outranks
 * the container and overflows the panel body (which then clips or scrolls).
 */
describe('TreemapComponent (sizing)', () => {
  it('fills the container height without a floor that could overflow it', () => {
    const { root } = renderTreemap();
    const css = stylesFor(root);

    expect(css).toContain('height:100%');
    expect(css).not.toContain('min-height');
  });

  it('sizes the plot area with a shrinkable preferred height, not a floor', () => {
    const { body } = renderTreemap();
    const css = stylesFor(body);

    expect(css).toContain('flex:1 1 auto');
    expect(css).toContain('height:360px');
    expect(css).toContain('min-height:0');
  });

  it('gives the empty state the same sizing frame', () => {
    const { root, body } = renderTreemap({ root: { id: 'root', name: 'root', value: 0 } });

    // The positive assertions guard against a vacuous `not.toContain`.
    expect(stylesFor(root)).toContain('height:100%');
    expect(stylesFor(root)).not.toContain('min-height');
    expect(stylesFor(body)).toContain('flex:1 1 auto');
    expect(stylesFor(body)).toContain('height:360px');
  });
});
