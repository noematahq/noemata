import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { DrawerCascade } from './drawer_cascade.tsx';
import { DrawerComponent } from './drawer_component.tsx';

// @vitest-environment happy-dom

afterEach(() => {
  cleanup();
});

/**
 * An always-open drawer, so a cascade can be asserted at rest. Mirrors what the
 * reducer emits: `open` starts true and `setOpen` is stable across renders.
 */
function OpenDrawer({
  title,
  size,
  children,
}: {
  title: string;
  size: Size;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <DrawerComponent id={title} size={size} open={open} setOpen={setOpen}>
      {{ title, body: children }}
    </DrawerComponent>
  );
}

function renderCascade(children: ReactNode) {
  render(
    <ChakraProvider value={system}>
      <DrawerCascade>{children}</DrawerCascade>
    </ChakraProvider>,
  );
}

/** The declarations emotion generated for this element's hashed classes. */
function declarationsFor(el: Element): Map<string, string> {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  const rules = Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .flatMap((text) => Array.from(text.matchAll(/\{([^{}]*)\}/g), (match) => match[1]))
    .flatMap((body) => body.split(';'));

  return new Map(
    rules
      .map((rule) => rule.split(/:(.*)/s).map((part) => part.trim()))
      .filter((parts): parts is [string, string] => parts.length >= 2 && parts[1] !== '')
      .map(([property, value]) => [property, value]),
  );
}

/** `title → 'right..left'`, the horizontal band each panel occupies. */
function serializePanels() {
  return Object.fromEntries(
    screen.getAllByRole('dialog').map((panel) => {
      const declarations = declarationsFor(panel);
      const label = panel.querySelector('h2')?.textContent ?? '';
      return [label, `${declarations.get('right')} .. ${declarations.get('width')}`];
    }),
  );
}

function cascadeWidth(): string | undefined {
  const container = screen.getAllByRole('dialog')[0].parentElement;
  if (!container) {
    throw new Error('cascade container not rendered');
  }
  return declarationsFor(container).get('width');
}

describe('DrawerComponent', () => {
  it('lays a single drawer out flush against the cascade edge', () => {
    renderCascade(<OpenDrawer title="Only" size="md" />);

    expect(serializePanels()).toEqual({ Only: '0px .. 28rem' });
    expect(cascadeWidth()).toBe('calc(28rem)');
  });

  it('stacks differently sized drawers edge to edge, with no gap or overlap', () => {
    renderCascade(
      <OpenDrawer title="Root" size="lg">
        <OpenDrawer title="Child" size="xs">
          <OpenDrawer title="Grandchild" size="2xl" />
        </OpenDrawer>
      </OpenDrawer>,
    );

    // `lg` 32rem | `xs` 20rem | `2xl` 48rem — each panel starts where the
    // combined widths of the drawers on top of it end.
    expect(serializePanels()).toEqual({
      Root: 'calc(20rem + 48rem) .. 32rem',
      Child: 'calc(48rem) .. 20rem',
      Grandchild: '0px .. 48rem',
    });
    expect(cascadeWidth()).toBe('calc(32rem + 20rem + 48rem)');
  });

  it('re-lays the cascade out when the topmost drawer closes', () => {
    renderCascade(
      <OpenDrawer title="Root" size="lg">
        <OpenDrawer title="Child" size="xs" />
      </OpenDrawer>,
    );

    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Child' })).getByLabelText('Close drawer'),
    );

    expect(serializePanels()).toEqual({ Root: '0px .. 32rem' });
    expect(cascadeWidth()).toBe('calc(32rem)');
  });
});
