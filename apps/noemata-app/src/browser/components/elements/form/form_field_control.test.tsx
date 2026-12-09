// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ElementFormField } from '@noemata/frames/shared/blocks/nodes/blocks/form/form_element.ts';
import { FormFieldControl } from './form_field_control.tsx';

afterEach(() => {
  cleanup();
});

function numberField(value: unknown, setValue: ElementFormField['setValue']): ElementFormField {
  return {
    key: 'count',
    title: 'Count',
    required: false,
    input: { number: { integer: false } },
    value,
    setValue,
    error: null,
  };
}

function secretField(value: unknown): ElementFormField {
  return {
    key: 'credential',
    title: 'Credential',
    required: true,
    input: {
      secret: {
        options: [],
        loading: false,
        creation: { create: vi.fn(), busy: false },
      },
    },
    value,
    setValue: vi.fn(),
    error: null,
  };
}

function control(field: ElementFormField) {
  return (
    <ChakraProvider value={system}>
      <FormFieldControl field={field} preview={null} disabled={false} />
    </ChakraProvider>
  );
}

describe('FormFieldControl', () => {
  test('clears the typed text of a number field when its value is reset', async () => {
    const setValue = vi.fn();
    const view = render(control(numberField(undefined, setValue)));
    const input = view.container.querySelector('input')!;
    // The focused number input writes typed values to the DOM in an animation frame.
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.input(input, { target: { value: '7' } });
      await Promise.resolve();
    });
    view.rerender(control(numberField(7, setValue)));
    await waitFor(() => expect(input.value).toBe('7'));
    view.rerender(control(numberField(undefined, setValue)));
    await waitFor(() => expect(input.value).toBe(''));
    expect(setValue.mock.calls).toEqual([[7]]);
  });

  test('shows the creation panel while New secret is chosen and returns to the selection once a created secret is selected', async () => {
    const view = render(control(secretField(undefined)));
    expect(view.queryByText('Create declaration')).toBeNull();
    await act(async () => {
      fireEvent.click(view.getByText('New secret'));
    });
    await waitFor(() => expect(view.queryByText('Create declaration')).not.toBeNull());
    view.rerender(control(secretField({ '@expr/secret': '@frames/mine/credential.secret.json' })));
    await waitFor(() => expect(view.queryByText('Create declaration')).toBeNull());
  });
});
