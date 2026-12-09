// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { TimerangePickerPanel } from './timerange_picker_panel.tsx';

afterEach(() => {
  cleanup();
});

// A single UTC day. Every expectation below is the UTC reading of a fixed
// instant, so the file says the same thing whatever zone the host runs in.
const JAN_15 = Date.UTC(2026, 0, 15);
const JAN_16 = Date.UTC(2026, 0, 16);

function renderPanel(timerange: Timerange = { start: JAN_15, end: JAN_16 }) {
  const onApply = vi.fn();
  const view = render(
    <ChakraProvider value={defaultSystem}>
      <TimerangePickerPanel timerange={timerange} onApply={onApply} onCancel={() => {}} />
    </ChakraProvider>,
  );
  const input = (name: 'Range start' | 'Range end') =>
    view.getByLabelText(name) as HTMLInputElement;
  const pickDay = (label: string) => fireEvent.click(view.getByLabelText(label));
  const apply = () => fireEvent.click(view.getByText('Apply'));
  return { ...view, onApply, input, pickDay, apply };
}

describe('TimerangePickerPanel', () => {
  it('shows the window it was given as a UTC wall clock', () => {
    const { input } = renderPanel();

    expect(input('Range start').value).toBe('Jan 15, 2026 00:00');
    expect(input('Range end').value).toBe('Jan 16, 2026 00:00');
  });

  it('picks a day as the UTC midnight-to-midnight it covers', () => {
    const { input, pickDay, apply, onApply } = renderPanel();

    // The start side is active first, and selecting moves focus to the end.
    // Both days sit inside the current window, so neither trips the swap below.
    pickDay('January 10, 2026');
    pickDay('January 12, 2026');
    apply();

    // The end bound is exclusive, so picking the 12th ends at the 13th's start.
    expect(input('Range start').value).toBe('Jan 10, 2026 00:00');
    expect(input('Range end').value).toBe('Jan 13, 2026 00:00');
    expect(onApply).toHaveBeenCalledWith({
      start: Date.UTC(2026, 0, 10),
      end: Date.UTC(2026, 0, 13),
    });
  });

  it('swaps the bounds when the picked start is not before the end', () => {
    const { input, pickDay } = renderPanel();

    // The 20th is past the current end (the 16th), so it becomes the end and
    // the day the window already ended within becomes the start.
    pickDay('January 20, 2026');

    expect(input('Range start').value).toBe('Jan 15, 2026 00:00');
    expect(input('Range end').value).toBe('Jan 21, 2026 00:00');
  });

  it('reads a typed bound back in UTC', () => {
    const { input, apply, onApply } = renderPanel();

    fireEvent.change(input('Range start'), { target: { value: 'Jan 14, 2026 09:30' } });
    fireEvent.blur(input('Range start'));
    apply();

    expect(onApply).toHaveBeenCalledWith({
      start: Date.UTC(2026, 0, 14, 9, 30),
      end: JAN_16,
    });
  });
});
