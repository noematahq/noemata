import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type * as TimerangeFormat from '../elements/timerange/timerange_format.ts';
import type { WorkspaceContextValue } from '../../workspace/workspace_types.ts';
import { CellTimerangePicker } from './cell_timerange_picker.tsx';

const HOUR_MS = 3_600_000;

const resolveSettings = vi.hoisted(() => vi.fn<(routeId: string) => Promise<FrameSettings>>());

vi.mock('../../workspace/use_workspace_context.ts', () => ({
  useWorkspaceContext: (): WorkspaceContextValue =>
    ({ frameStore: { resolveSettings } }) as unknown as WorkspaceContextValue,
}));

// Render the window as `<span ms> <from>→<to>` rather than a locale- and
// timezone-dependent string, so the assertions read the resolved window *and*
// the bounds it kept — the real formatter derives its quick-range label ("Last 7
// days") from those bounds, so a window that dropped them would read wrong.
type TimerangeFormatModule = typeof TimerangeFormat;

vi.mock('../elements/timerange/timerange_format.ts', async (importOriginal) => {
  const { isRelativeTimerange } = await import('@noemata/std/timerange/timerange_utils.ts');
  const { formatTimeBound } = await import('@noemata/std/timerange/timerange_url_format.ts');
  return {
    // Spread the real module: this factory replaces it for every file that
    // shares the worker, so returning only the one override leaves the rest
    // (`formatDate`, …) undefined for whoever imports them next.
    ...(await importOriginal<TimerangeFormatModule>()),
    formatTimerange: (range: Timerange) => {
      const span = String(range.end - range.start);
      return isRelativeTimerange(range)
        ? `${span} ${formatTimeBound(range.from)}→${formatTimeBound(range.to)}`
        : span;
    },
  };
});

function renderPicker(props: { frame?: string; from?: string; to?: string; readOnly?: boolean }) {
  render(
    <ChakraProvider value={defaultSystem}>
      <CellTimerangePicker {...props} onChange={() => {}} />
    </ChakraProvider>,
  );
}

/** The chip's rendered window (the clear button carries no window text). */
function chipText(): string | undefined {
  return screen.getAllByRole('button').find((el) => /^\d/.test(el.textContent ?? ''))?.textContent;
}

/**
 * Wait for the chip to display exactly `expected`. Polling for the target
 * (rather than reading once) is what makes the frame's window observable: the
 * chip renders the built-in immediately and settles on the resolved one when
 * `resolveSettings` lands.
 */
async function expectWindow(expected: string): Promise<void> {
  await waitFor(() => {
    expect(chipText()).toBe(expected);
  });
}

const BUILTIN_WINDOW = `${15 * 60_000} now-15m→now`;

describe('CellTimerangePicker', () => {
  beforeEach(() => {
    resolveSettings.mockReset();
  });

  // No auto-cleanup in this suite's environment; without it a previous test's
  // chip stays mounted and the queries below read it instead.
  afterEach(() => {
    cleanup();
  });

  it("shows the window a pinned frame's route resolves, with nothing to clear", async () => {
    resolveSettings.mockResolvedValue({
      default_timerange: { from: { value: -24, unit: 'hours' } },
    });
    renderPicker({ frame: '@opentelemetry' });

    // The frame's declared default — not the 15-minute built-in the control
    // used to seed regardless of what the cell actually queried.
    await expectWindow(`${24 * HOUR_MS} now-24h→now`);
    expect(resolveSettings).toHaveBeenCalledWith('@opentelemetry');
    // Nothing is pinned here, so there is nothing to clear.
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('falls back to the built-in window when the frame declares none', async () => {
    resolveSettings.mockResolvedValue({});
    renderPicker({ frame: '@opentelemetry' });
    await expectWindow(BUILTIN_WINDOW);
    expect(resolveSettings).toHaveBeenCalledWith('@opentelemetry');
  });

  it('falls back to the built-in window when the frame fails to resolve', async () => {
    // A deleted or mistyped `frame` fence: the cell reports that itself, so the
    // control just shows the window that will actually apply.
    resolveSettings.mockRejectedValue(new Error('no such frame'));
    renderPicker({ frame: 'gone' });
    await expectWindow(BUILTIN_WINDOW);
  });

  it('shows the pinned window over the frame default, and offers to clear it', async () => {
    resolveSettings.mockResolvedValue({
      default_timerange: { from: { value: -24, unit: 'hours' } },
    });
    renderPicker({
      frame: '@opentelemetry',
      from: '2026-06-01T00:00:00Z',
      to: '2026-06-01T01:00:00Z',
    });

    await expectWindow(`${HOUR_MS} 2026-06-01T00:00:00Z→2026-06-01T01:00:00Z`);
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();
  });

  // The window an authored (or agent-written) cell most often carries: date math
  // with no `to`. It is a pinned window like any other — the chip showed the
  // inherited built-in instead, contradicting the seven days of data below it.
  it('shows a relative `from` as the pinned window, with `to` defaulting to now', async () => {
    resolveSettings.mockResolvedValue({});
    renderPicker({ frame: '@opentelemetry', from: 'now-7d' });

    await expectWindow(`${7 * 24 * HOUR_MS} now-7d→now`);
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();
  });

  it('pins a rounded date-math window', async () => {
    renderPicker({ from: 'now-1d/d', to: 'now/d' });
    // Both bounds snap to the same midnight, so the window is exactly a day.
    await expectWindow(`${24 * HOUR_MS} now-1d/d→now/d`);
  });

  it('reads a malformed bound as unpinned', async () => {
    // The cell itself reports the bad bound; the chip just shows the window that
    // will actually apply rather than a second complaint.
    renderPicker({ from: 'last tuesday' });
    await expectWindow(BUILTIN_WINDOW);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('ignores a `to` with no `from`, which pins nothing', async () => {
    renderPicker({ to: '2026-06-01T01:00:00Z' });
    await expectWindow(BUILTIN_WINDOW);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('resolves the built-in window when no frame is bound', async () => {
    renderPicker({});
    await expectWindow(BUILTIN_WINDOW);
    expect(resolveSettings).not.toHaveBeenCalled();
  });

  // View mode still resolves and shows the window — an unpinned cell is exactly
  // where a reader would otherwise be left guessing what produced the result.
  it('shows the inherited window in read-only mode, as a disabled control', async () => {
    resolveSettings.mockResolvedValue({
      default_timerange: { from: { value: -24, unit: 'hours' } },
    });
    renderPicker({ frame: '@opentelemetry', readOnly: true });

    await expectWindow(`${24 * HOUR_MS} now-24h→now`);
    const chip = screen.getAllByRole('button').find((el) => /^\d/.test(el.textContent ?? ''));
    expect((chip as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('shows a pinned window in read-only mode with nothing to clear', async () => {
    resolveSettings.mockResolvedValue({});
    renderPicker({
      frame: '@opentelemetry',
      from: '2026-06-01T00:00:00Z',
      to: '2026-06-01T01:00:00Z',
      readOnly: true,
    });

    await expectWindow(`${HOUR_MS} 2026-06-01T00:00:00Z→2026-06-01T01:00:00Z`);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });
});
