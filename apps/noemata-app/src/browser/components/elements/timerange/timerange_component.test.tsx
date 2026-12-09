// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import { TimerangeComponent } from './timerange_component.tsx';

afterEach(() => {
  cleanup();
});

function renderPicker(timerange: Timerange) {
  const setTimerange = vi.fn<StateSetter<Timerange>>();
  const view = render(
    <ChakraProvider value={defaultSystem}>
      <TimerangeComponent timerange={timerange} setTimerange={setTimerange} />
    </ChakraProvider>,
  );
  const refresh = () => fireEvent.click(view.getByLabelText('Refresh time range'));
  return { setTimerange, refresh };
}

describe('TimerangeComponent refresh', () => {
  it('re-publishes an absolute window as a new object with the same bounds', () => {
    const timerange = { start: Date.UTC(2026, 0, 15), end: Date.UTC(2026, 0, 16) };
    const { setTimerange, refresh } = renderPicker(timerange);

    refresh();

    expect(setTimerange).toHaveBeenCalledTimes(1);
    const [published] = setTimerange.mock.calls[0]!;
    expect(published).toEqual(timerange);
    // Queries re-run on every window emission, so the refresh must publish a new object.
    expect(published).not.toBe(timerange);
  });

  it('re-resolves a relative window against the current time', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 16));
    const timerange: Timerange = {
      from: { value: -1, unit: 'hours' },
      to: 'now',
      start: Date.UTC(2026, 0, 15, 22),
      end: Date.UTC(2026, 0, 15, 23),
      label: 'Last 1 hour',
    };
    const { setTimerange, refresh } = renderPicker(timerange);

    refresh();
    vi.restoreAllMocks();

    expect(setTimerange.mock.calls).toEqual([
      [
        {
          from: { value: -1, unit: 'hours' },
          to: 'now',
          start: Date.UTC(2026, 0, 15, 23),
          end: Date.UTC(2026, 0, 16),
          label: 'Last 1 hour',
        },
      ],
    ]);
  });
});

describe('TimerangeComponent keyboard', () => {
  it('moves focus into the open picker on Tab instead of past it', async () => {
    const timerange = { start: Date.UTC(2026, 0, 15), end: Date.UTC(2026, 0, 16) };
    const view = render(
      <ChakraProvider value={defaultSystem}>
        <TimerangeComponent timerange={timerange} setTimerange={vi.fn<StateSetter<Timerange>>()} />
      </ChakraProvider>,
    );
    const trigger = view.getByLabelText('Time range');

    fireEvent.click(trigger);
    const rangeStart = await view.findByLabelText('Range start');
    const tab = fireEvent.keyDown(trigger, { key: 'Tab' });

    expect({ defaultPrevented: !tab, focused: document.activeElement === rangeStart }).toEqual({
      defaultPrevented: true,
      focused: true,
    });
  });
});
