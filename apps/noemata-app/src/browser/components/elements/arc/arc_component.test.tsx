// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import type { ElementArc } from '@noemata/frames/shared/blocks/nodes/blocks/arc/arc_element.ts';
import { ArcComponent } from './arc_component.tsx';

afterEach(() => {
  cleanup();
});

const ROOT: HierarchyNode = {
  id: 'root',
  name: 'root',
  value: 0,
  children: [
    { id: 'root/ok', name: 'ok', value: 60 },
    { id: 'root/error', name: 'error', value: 40 },
  ],
};

function renderArc(props: Partial<ComponentProps<ElementArc>> = {}) {
  const { container } = render(
    <ChakraProvider value={system}>
      <ArcComponent root={ROOT} innerRadius={0} hasColorColumn={false} {...props} />
    </ChakraProvider>,
  );
  const root = container.firstElementChild;
  // The measured plot area is the flex column's first child; the svg inside it
  // only exists once `useDimensions` reports a size, which happy-dom never does.
  const body = root?.firstElementChild;
  if (!root || !body) {
    throw new Error('arc not rendered');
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
 * Sizing contract (shared with treemap/waffle/graph via `fillHeight`): the
 * chart fills exactly the height its container grants and falls back to an
 * intrinsic height only where the container has none. A `min-height` floor
 * anywhere in the chain outranks the container and overflows the panel body.
 */
describe('ArcComponent (sizing)', () => {
  it('fills the container height without a floor that could overflow it', () => {
    const { root } = renderArc();
    const css = stylesFor(root);

    expect(css).toContain('height:100%');
    expect(css).not.toContain('min-height:200px');
  });

  it('gives the measured body a shrinkable preferred size', () => {
    const { body } = renderArc();
    const css = stylesFor(body);

    expect(css).toContain('flex:1 1 auto');
    expect(css).toContain('height:200px');
    expect(css).toContain('min-height:0');
  });

  it('renders the empty state inside the same sizing frame', () => {
    const { container } = render(
      <ChakraProvider value={system}>
        <ArcComponent
          root={{ id: 'root', name: 'root', value: 0 }}
          innerRadius={0}
          hasColorColumn={false}
        />
      </ChakraProvider>,
    );
    const frame = container.firstElementChild?.firstElementChild;
    if (!frame) {
      throw new Error('empty state not rendered');
    }
    const css = stylesFor(frame);
    expect(css).toContain('flex:1 1 auto');
    expect(css).toContain('min-height:0');
  });
});
