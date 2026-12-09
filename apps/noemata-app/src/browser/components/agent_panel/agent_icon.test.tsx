// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import { AgentIcon } from './agent_icon.tsx';

afterEach(() => {
  cleanup();
});

function renderIcon(active: boolean) {
  const { container } = render(
    <ChakraProvider value={system}>
      <AgentIcon active={active} />
    </ChakraProvider>,
  );
  return container;
}

/** The glyph's shapes, in document order, per rendered copy. */
function copies(container: Element): string[][] {
  return [...container.querySelectorAll('svg[viewBox]')].map((svg) =>
    [...svg.querySelectorAll('path, rect')].map((s) => s.getAttribute('d') ?? s.tagName),
  );
}

describe('AgentIcon', () => {
  test('draws the same glyph whether or not it is active', () => {
    // Active and inactive are one drawing under two fills, not two drawings —
    // the agent button swaps this for a bare `LuBot`, so any difference in the
    // mark itself would show as the icon changing shape on toggle.
    expect(copies(renderIcon(true))).toEqual(copies(renderIcon(false)));
  });

  test('stacks a fill copy under the outline, as every gradient icon does', () => {
    const container = renderIcon(true);
    const drawn = copies(container);

    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toEqual(drawn[1]);
    // The fill copy's own layer is hidden from assistive tech. Read the layer,
    // not the icon: Chakra's `Icon` marks every SVG `aria-hidden`, so both
    // copies match a `closest('[aria-hidden])` either way.
    const layers = [...container.querySelectorAll('svg[viewBox]')].map((s) => s.parentElement!);
    expect(layers.map((l) => l.getAttribute('aria-hidden'))).toEqual(['true', null]);
  });
});
