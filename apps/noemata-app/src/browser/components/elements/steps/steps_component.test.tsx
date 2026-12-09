// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ComponentProps } from 'react';
import { StoryRouter } from '../testing/story_router.tsx';
import { StepsComponent } from './steps_component.tsx';

afterEach(() => {
  cleanup();
});

describe('StepsComponent', () => {
  it('renders steps without child blocks', async () => {
    // The snapshot holds `null` children when no shown step has a child block.
    const props: ComponentProps<typeof StepsComponent> = {
      steps: [
        { title: 'Template', state: 'current', description: 'Choose a template.' },
        { title: 'Entry', state: 'upcoming' },
      ],
      children: null,
    };
    const { findByText } = render(
      <ChakraProvider value={defaultSystem}>
        <StoryRouter pathname="/@frames/services">
          <StepsComponent {...props} />
        </StoryRouter>
      </ChakraProvider>,
    );
    const texts = await Promise.all(
      ['Template', 'Choose a template.', 'Entry'].map(
        async (text) => (await findByText(text)).textContent,
      ),
    );
    expect(texts).toEqual(['Template', 'Choose a template.', 'Entry']);
  });
});
