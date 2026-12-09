// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ElementStepState as StepState } from '@noemata/frames/shared/blocks/nodes/blocks/steps/steps_element.ts';
import { FormStepper } from './form_stepper.tsx';

afterEach(() => {
  cleanup();
});

describe('FormStepper', () => {
  it('numbers the steps and shows the content of the current step', () => {
    const states: StepState[] = ['done', 'current', 'upcoming'];
    const { container } = render(
      <ChakraProvider value={defaultSystem}>
        <FormStepper
          steps={states.map((state, index) => ({
            title: `Step ${state}`,
            number: index + 1,
            description: `About ${state}`,
            state,
            content: <span>fields</span>,
            summary: <span>summary</span>,
            edit: <span>Edit</span>,
          }))}
        />
      </ChakraProvider>,
    );
    const lines = [...container.querySelectorAll('p, a, div, span')]
      .filter((element) => element.children.length === 0 && element.textContent !== '')
      .map((element) => element.textContent);
    expect(lines).toEqual([
      'Step done',
      'Edit',
      'summary',
      '2',
      'Step current',
      'fields',
      '3',
      'Step upcoming',
      'About upcoming',
    ]);
  });
});
