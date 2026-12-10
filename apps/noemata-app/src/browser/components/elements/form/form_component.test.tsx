// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementForm,
  ElementFormSubmit,
} from '@noemata/frames/shared/blocks/nodes/blocks/form/form_element.ts';
import { StoryRouter } from '../testing/story_router.tsx';
import { FormComponent } from './form_component.tsx';

afterEach(() => {
  cleanup();
});

type FormProps = ComponentProps<ElementForm['@element/form']>;

function submitOf(title: string, busy: boolean, disabled: boolean): ElementFormSubmit {
  return { title, onSubmit: vi.fn(), busy, disabled, ariaExpanded: false };
}

/** A two-step wizard on `active`, with a submit step whose run is `busy`. */
function formProps(active: number, busy: boolean): FormProps {
  return {
    wizard: { active, busy, next: vi.fn(), back: vi.fn(), edit: vi.fn() },
    submitStep: {
      title: 'Review',
      submit: submitOf('Create', busy, busy),
      error: 'The entry already exists.',
    },
    completedSteps: [{ title: 'Template', edit: { frame_id: '+/manage/templates' } }],
    steps: [
      { title: 'Basics', fields: [] },
      { title: 'Details', fields: [] },
    ],
    submit: submitOf('Next', false, busy),
  };
}

/** The label of every button and link, with `disabled` or the link's `href`, in document order. */
function controlsOf(container: HTMLElement): Array<[string, boolean | string]> {
  return [...container.querySelectorAll('button, a')].map((control) => [
    control.getAttribute('aria-label') ?? control.textContent ?? '',
    control instanceof HTMLButtonElement ? control.disabled : (control.getAttribute('href') ?? ''),
  ]);
}

async function renderForm(props: FormProps) {
  const view = render(
    <ChakraProvider value={defaultSystem}>
      <StoryRouter pathname="/@frames/+/manage/connectors/new">
        <FormComponent {...props} />
      </StoryRouter>
    </ChakraProvider>,
  );
  await view.findByText('Review');
  return view;
}

describe('FormComponent', () => {
  it('disables every step navigation control while the submit step runs', async () => {
    const { container } = await renderForm(formProps(2, true));
    expect(controlsOf(container)).toEqual([
      ['Edit Template', true],
      ['Edit Basics', true],
      ['Edit Details', true],
      ['Edit Basics', true],
      ['Edit Details', true],
      ['Back', true],
      ['Create', true],
    ]);
  });

  it('enables step navigation once the submit step is idle', async () => {
    const { container } = await renderForm(formProps(2, false));
    expect(controlsOf(container)).toEqual([
      ['Edit Template', '/@frames/+/manage/templates'],
      ['Edit Basics', false],
      ['Edit Details', false],
      ['Edit Basics', false],
      ['Edit Details', false],
      ['Back', false],
      ['Create', false],
    ]);
  });
});
