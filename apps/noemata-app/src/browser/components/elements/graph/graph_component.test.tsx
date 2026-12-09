import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementGraphInput,
  GraphNode,
} from '@noemata/frames/shared/blocks/nodes/blocks/graph/graph_element.ts';
import { GraphComponent } from './graph_component.tsx';
import { computeLayout, type LayoutVertex } from './graph_layout.ts';

// @vitest-environment happy-dom

vi.mock('./graph_layout.ts', () => ({
  computeLayout: vi.fn(async (vertices: LayoutVertex[]) => ({
    positions: new Map(vertices.map(({ id }, i) => [id, { x: i * 200, y: 0 }])),
    groups: [],
    size: { width: vertices.length * 200, height: 48 },
  })),
}));

beforeEach(() => {
  vi.mocked(computeLayout).mockClear();
});

afterEach(() => {
  cleanup();
});

const NODES = new Map<string, GraphNode>([
  ['frontend', { title: 'frontend' }],
  ['cart', { title: 'cart' }],
]);

function renderGraph(props: Partial<ComponentProps<ElementGraphInput>> = {}) {
  const { container } = render(
    <ChakraProvider value={system}>
      <GraphComponent nodes={NODES} edges={[{ from: 'frontend', to: 'cart' }]} {...props} />
    </ChakraProvider>,
  );
  const root = container.firstElementChild;
  const body = root?.firstElementChild;
  if (!root || !body) {
    throw new Error('graph not rendered');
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
 * Sizing contract: the canvas fills exactly the height its container grants and
 * falls back to an intrinsic height only where the container has none (the
 * process map ships inside a content-sized `@block/column`). A `min-height`
 * floor breaks the first half — it outranks the container and overflows the
 * panel body, which then clips or scrolls.
 */
describe('GraphComponent (sizing)', () => {
  it('fills the container height without a floor that could overflow it', () => {
    const { root } = renderGraph();
    const css = stylesFor(root);

    expect(css).toContain('height:100%');
    expect(css).not.toContain('min-height');
  });

  it('sizes the canvas with a shrinkable preferred height, not a floor', () => {
    const { body } = renderGraph();
    const css = stylesFor(body);

    expect(css).toContain('flex:1 1 auto');
    expect(css).toContain('height:420px');
    expect(css).toContain('min-height:0');
  });

  it('gives the empty state the same sizing frame', () => {
    const { root, body } = renderGraph({ nodes: new Map(), edges: [] });

    // The positive assertions guard against a vacuous `not.toContain`.
    expect(stylesFor(root)).toContain('height:100%');
    expect(stylesFor(root)).not.toContain('min-height');
    expect(stylesFor(body)).toContain('flex:1 1 auto');
    expect(stylesFor(body)).toContain('height:420px');
  });
});

describe('GraphComponent (layout)', () => {
  const graph = (nodes: Map<string, GraphNode>, weight: number) => (
    <ChakraProvider value={system}>
      <GraphComponent nodes={nodes} edges={[{ from: 'frontend', to: 'cart', weight }]} />
    </ChakraProvider>
  );

  it('reuses the layout of a refresh that keeps the graph shape and lays out again when it changes', async () => {
    const { rerender } = render(graph(NODES, 1));
    await waitFor(() => expect(computeLayout).toHaveBeenCalledTimes(1));

    // New titles and weights, same vertex ids and edge endpoints.
    const renamed = new Map<string, GraphNode>([
      ['frontend', { title: 'web' }],
      ['cart', { title: 'basket' }],
    ]);
    await act(async () => {
      rerender(graph(renamed, 40));
    });
    expect(computeLayout).toHaveBeenCalledTimes(1);

    const grown = new Map(renamed).set('checkout', { title: 'checkout' });
    await act(async () => {
      rerender(graph(grown, 40));
    });
    await waitFor(() => expect(computeLayout).toHaveBeenCalledTimes(2));
  });

  it('lays the graph out again when a vertex moves to another group', async () => {
    const { rerender } = render(graph(NODES, 1));
    await waitFor(() => expect(computeLayout).toHaveBeenCalledTimes(1));

    const grouped = new Map(NODES).set('cart', { title: 'cart', group: 'shop' });
    await act(async () => {
      rerender(graph(grouped, 1));
    });
    await waitFor(() => expect(computeLayout).toHaveBeenCalledTimes(2));
    expect(vi.mocked(computeLayout).mock.calls[1][0]).toEqual([
      { id: 'frontend', group: undefined },
      { id: 'cart', group: 'shop' },
    ]);
  });

  it('lays the graph out at the chip size of the layout, `lg` by default', async () => {
    const { rerender } = render(graph(NODES, 1));
    await waitFor(() => expect(computeLayout).toHaveBeenCalledTimes(1));
    expect(vi.mocked(computeLayout).mock.calls[0][3]).toMatchObject({ width: 176, height: 48 });

    await act(async () => {
      rerender(
        <ChakraProvider value={system}>
          <GraphComponent
            nodes={NODES}
            edges={[{ from: 'frontend', to: 'cart' }]}
            layout={{ chipSize: 'xs' }}
          />
        </ChakraProvider>,
      );
    });
    await waitFor(() => expect(computeLayout).toHaveBeenCalledTimes(2));
    expect(vi.mocked(computeLayout).mock.calls[1][3]).toMatchObject({ width: 144, height: 24 });
  });
});

/** The text of the hover dimming stylesheet, empty when nothing is dimmed. */
function dimmingRules(container: HTMLElement): string {
  return Array.from(container.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => text.includes('opacity'))
    .join('');
}

describe('GraphComponent (groups)', () => {
  const layoutWithGroup = async () => ({
    positions: new Map([
      ['frontend', { x: 12, y: 28 }],
      ['cart', { x: 212, y: 28 }],
    ]),
    groups: [{ id: 'group:shop', label: 'shop', x: 0, y: 0, width: 400, height: 88 }],
    size: { width: 400, height: 88 },
  });

  it('calls onGroupClick with the label when a caption is clicked', async () => {
    vi.mocked(computeLayout).mockImplementationOnce(layoutWithGroup);
    const onGroupClick = vi.fn();
    const { findByText } = render(
      <ChakraProvider value={system}>
        <GraphComponent
          nodes={NODES}
          edges={[{ from: 'frontend', to: 'cart' }]}
          onGroupClick={onGroupClick}
          groupAriaHasPopup="dialog"
        />
      </ChakraProvider>,
    );

    // happy-dom does not measure ReactFlow nodes, so the caption remains hidden
    // from role queries.
    const caption = (await findByText('shop')).closest('button')!;
    expect(caption.getAttribute('aria-haspopup')).toBe('dialog');
    act(() => caption.click());
    expect(onGroupClick).toHaveBeenCalledWith('shop');
  });

  it('leaves the vertices undimmed while a clickable caption is hovered', async () => {
    vi.mocked(computeLayout).mockImplementationOnce(layoutWithGroup);
    const { findByText, container } = render(
      <ChakraProvider value={system}>
        <GraphComponent
          nodes={NODES}
          edges={[{ from: 'frontend', to: 'cart' }]}
          onGroupClick={() => {}}
        />
      </ChakraProvider>,
    );
    const caption = (await findByText('shop')).closest('button')!;
    const vertex = container.querySelector('[data-id="frontend"]')!;

    // The positive case guards against a vacuous negative one.
    fireEvent.mouseEnter(vertex);
    await waitFor(() => expect(dimmingRules(container)).toContain('graph-vertex'));
    fireEvent.mouseLeave(vertex);
    await waitFor(() => expect(dimmingRules(container)).toBe(''));

    fireEvent.mouseEnter(caption.closest('.react-flow__node')!);
    expect(dimmingRules(container)).toBe('');
  });

  it('draws a plain caption without onGroupClick', async () => {
    vi.mocked(computeLayout).mockImplementationOnce(layoutWithGroup);
    const { findByText } = render(
      <ChakraProvider value={system}>
        <GraphComponent nodes={NODES} edges={[{ from: 'frontend', to: 'cart' }]} />
      </ChakraProvider>,
    );

    expect((await findByText('shop')).closest('button')).toBeNull();
  });
});
