// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ElementStory } from './element_story.tsx';
import { StoryRouter } from './story_router.tsx';

afterEach(() => {
  cleanup();
});

/**
 * The first render imports the block, expression, and element modules. A cold
 * transform cache in a full parallel run can exceed the default one-second wait.
 */
const RENDER_TIMEOUT_MS = 8000;

const FRAME_LINK: Block = {
  '@block/link': { route: { route: 'dashboard', text: 'Go to dashboard' } },
};

describe('ElementStory', () => {
  it('renders a frame link as an anchor without a surrounding router', async () => {
    render(
      <ChakraProvider value={system}>
        <ElementStory block={FRAME_LINK} />
      </ChakraProvider>,
    );

    const link = await screen.findByRole(
      'link',
      { name: 'Go to dashboard' },
      { timeout: RENDER_TIMEOUT_MS },
    );
    expect(link.getAttribute('href')).toBe('/@frames/dashboard');
  });

  it('renders under the surrounding router when the story provides one', async () => {
    render(
      <StoryRouter pathname="/@frames/services?from=now-1h&to=now">
        <ChakraProvider value={system}>
          <ElementStory block={FRAME_LINK} />
        </ChakraProvider>
      </StoryRouter>,
    );

    const link = await screen.findByRole(
      'link',
      { name: 'Go to dashboard' },
      { timeout: RENDER_TIMEOUT_MS },
    );
    expect(link.getAttribute('href')).toBe('/@frames/dashboard?from=now-1h&to=now');
  });
});
