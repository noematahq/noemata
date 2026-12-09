// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import { StackComponent } from './stack_component.tsx';

afterEach(() => {
  cleanup();
});

function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

/** A child's text, or `rule:<orientation>` for a divider rule. */
function describeChild(child: Element): string {
  return child.hasAttribute('data-stack-rule')
    ? `rule:${child.getAttribute('aria-orientation')}`
    : (child.textContent ?? '');
}

function renderStack(props: Partial<Parameters<typeof StackComponent>[0]> = {}) {
  const { container } = render(
    <ChakraProvider value={system}>
      <StackComponent direction="row" {...props}>
        {[<span key="a">one</span>, <span key="b">two</span>]}
      </StackComponent>
    </ChakraProvider>,
  );
  const root = container.firstElementChild;
  if (!root) {
    throw new Error('stack not rendered');
  }
  return root;
}

describe('StackComponent', () => {
  it('clears the flex `min-width: auto` floor so a nested stack can shrink', () => {
    // Without this a row of controls inside another row (a pair of pickers in a
    // panel header) holds its full intrinsic width and overflows its container,
    // never giving its children the chance to shrink.
    expect(stylesFor(renderStack())).toContain('min-width:0');
  });

  it('lets an authored width win over the floor', () => {
    expect(stylesFor(renderStack({ width: '60c' }))).toContain(
      'width:calc(var(--chakra-spacing-1) * 60)',
    );
  });

  it('shares three columns with a child that lays its parts on them', () => {
    const root = renderStack({ direction: 'column', tracked: true });

    expect(getComputedStyle(root).display).toBe('grid');
    const css = stylesFor(root);
    expect(css).toContain(
      'grid-template-columns:minmax(0, max-content) minmax(1.5rem, 2fr) minmax(0, max-content)',
    );
    expect(css).toMatch(/\[data-tracks\][^{]*\{[^}]*grid-template-columns:subgrid/);
    // The overlay wrapper must preserve the stack's grid columns.
    expect(css).toMatch(
      /\[data-stale-overlay\]:has\(> \[data-tracks\]\)\{display:grid!important;[^}]*grid-template-columns:subgrid/,
    );
  });

  it('renders a separator between adjacent children when divider is set', () => {
    const column = renderStack({ direction: 'column', gap: 'sm', divider: true });
    expect(Array.from(column.children, describeChild)).toEqual(['one', 'rule:horizontal', 'two']);

    const row = renderStack({ direction: 'row', divider: true });
    expect(Array.from(row.children, describeChild)).toEqual(['one', 'rule:vertical', 'two']);
  });

  it('gives a rule no main-axis size and hides it unless rendered children surround it', () => {
    const column = stylesFor(renderStack({ direction: 'column', divider: true }));
    expect(column).toMatch(/>\s*\[data-stack-rule\]\{[^}]*display:none/);
    expect(column).toMatch(/height:1px;[^}]*margin-bottom:-1px/);
    // A rule shows only between rendered children, including across an empty
    // stale frame, and with no other rule between it and the preceding child.
    expect(column).toMatch(
      /:not\(\[data-stack-rule\],\s*\[data-stale-frame\]:empty\)\s*~\s*\[data-stack-rule\]:has\([^{]*\{display:block/,
    );

    const row = stylesFor(renderStack({ direction: 'row', divider: true }));
    expect(row).toMatch(/width:1px;[^}]*margin-inline-end:-1px/);
  });

  it('draws no rule without a divider', () => {
    const root = renderStack();
    expect(Array.from(root.children, describeChild)).toEqual(['one', 'two']);
  });
});
