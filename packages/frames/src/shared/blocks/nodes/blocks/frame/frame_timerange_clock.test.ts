// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { frameDocumentKind } from '../../../../document/frame_document_kind.ts';
import {
  createTimerangeClock,
  seedTimerangeClock,
  type TimerangeClock,
} from '../../../runtime/timerange_clock.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';
import { pageRuntimeWith } from '../../testing/frame_runtime_resolver.ts';
import { staticFrameResolver } from '../../testing/static_frame_resolver.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

const MINUTE = 60_000;
const T0 = 1_800_000_000_000;

const LAST_30M: ExprTimerangeInput = { from: { value: -30, unit: 'minutes' } };
const LAST_24H: ExprTimerangeInput = { from: 'now-24h' };

/** A time picker bound to the window of the scope it renders in. */
const PICKER: AbstractBlock = { '@block/timerange': {} };

function setNow(now: number): void {
  vi.spyOn(Date, 'now').mockReturnValue(now);
}

function setUrl(search: string): void {
  window.history.replaceState(null, '', search ? `/?${search}` : '/');
}

/**
 * Opens a route with a `default_timerange` in its own engine, as the app does.
 * `content` must resolve to a time picker. Returns the picker's initial window
 * and setter.
 *
 * @param clock The clock the host seeds, or `null` for a host without one.
 */
async function openPage(
  clock: TimerangeClock | null,
  defaultTimerange: ExprTimerangeInput,
  content: AbstractBlock = PICKER,
) {
  const definition = { title: 'Page', view: { tables: {} } } as FrameDefinition;
  const runtime = createMockFrameRuntime({
    document: documentFromDefinition(frameDocumentKind, definition, {
      path: '@frames/page.frame.json',
    }),
  });
  const resolved = pageRuntimeWith(runtime, { settings: { default_timerange: defaultTimerange } });
  const resolver = staticFrameResolver(async () => resolved);
  const engine = await createTestEngine(undefined, undefined, undefined, undefined, resolver);
  if (clock) {
    seedTimerangeClock(engine.getRootContext(), clock);
  }
  const snapshot = await renderUnwrappedAndSettle(engine, {
    '@block/frame': { route: 'page', block: content },
  });
  expect(snapshot.root!.type).toBe('@element/timerange');
  const { timerange, setTimerange } = snapshot.root!.props as {
    timerange: Timerange;
    setTimerange: (next: Timerange) => void;
  };
  return { engine, timerange, setTimerange };
}

function bounds(timerange: Timerange): { start: number; end: number } {
  return { start: timerange.start, end: timerange.end };
}

beforeEach(() => {
  setUrl('');
  setNow(T0);
});

afterEach(() => {
  setUrl('');
  vi.restoreAllMocks();
});

describe('pages that share a clock resolve "now" to the same instant', () => {
  test('a page with the same default opens on the same window', async () => {
    const clock = createTimerangeClock();
    const first = await openPage(clock, LAST_30M);
    expect(bounds(first.timerange)).toEqual({ start: T0 - 30 * MINUTE, end: T0 });
    first.engine.dispose();

    setNow(T0 + 5 * MINUTE);
    const second = await openPage(clock, LAST_30M);
    expect(bounds(second.timerange)).toEqual({ start: T0 - 30 * MINUTE, end: T0 });
    second.engine.dispose();
  });

  test('a page with another default ends at the same instant', async () => {
    const clock = createTimerangeClock();
    const first = await openPage(clock, LAST_30M);
    first.engine.dispose();

    setNow(T0 + 5 * MINUTE);
    const second = await openPage(clock, LAST_24H);
    expect(bounds(second.timerange)).toEqual({ start: T0 - 24 * 60 * MINUTE, end: T0 });
    second.engine.dispose();
  });

  test('a relative range in the URL ends at the same instant', async () => {
    const clock = createTimerangeClock();
    const first = await openPage(clock, LAST_30M);
    first.engine.dispose();

    setNow(T0 + 5 * MINUTE);
    setUrl('from=now-1h&to=now');
    const second = await openPage(clock, LAST_30M);
    expect(bounds(second.timerange)).toEqual({ start: T0 - 60 * MINUTE, end: T0 });
    second.engine.dispose();
  });

  test('a nested scope with its own timerange ends at the same instant', async () => {
    const clock = createTimerangeClock();
    const first = await openPage(clock, LAST_30M);
    first.engine.dispose();

    setNow(T0 + 5 * MINUTE);
    const second = await openPage(clock, LAST_30M, {
      '@block/context': { timerange: { from: 'now-5m' }, block: PICKER },
    });
    expect(bounds(second.timerange)).toEqual({ start: T0 - 5 * MINUTE, end: T0 });
    second.engine.dispose();
  });

  test('an absolute range in the URL is unchanged', async () => {
    const clock = createTimerangeClock();
    setUrl(`from=${T0 - 10 * MINUTE}&to=${T0 - 5 * MINUTE}`);
    const page = await openPage(clock, LAST_30M);
    expect(bounds(page.timerange)).toEqual({ start: T0 - 10 * MINUTE, end: T0 - 5 * MINUTE });
    page.engine.dispose();
  });
});

describe('the picker re-stamps the clock', () => {
  test('the applied window and the next page end at the instant of the pick', async () => {
    const clock = createTimerangeClock();
    const first = await openPage(clock, LAST_30M);
    setNow(T0 + 2 * MINUTE);
    // The picker resolves the range on its own clock, a few milliseconds
    // before the scope's instant is re-stamped.
    first.setTimerange({
      start: T0 + 2 * MINUTE - 60 * MINUTE - 7,
      end: T0 + 2 * MINUTE - 7,
      from: 'now-1h',
      to: 'now',
      label: 'Last hour',
    });
    await first.engine.waitUntilSettled();
    const applied = buildUnwrappedSnapshot(first.engine).root!.props!.timerange;
    expect(applied).toEqual({
      start: T0 + 2 * MINUTE - 60 * MINUTE,
      end: T0 + 2 * MINUTE,
      from: 'now-1h',
      to: 'now',
      label: 'Last hour',
    });
    first.engine.dispose();

    setNow(T0 + 5 * MINUTE);
    const second = await openPage(clock, LAST_30M);
    // The pick wrote `now-1h` to the URL, which the next page reads.
    expect(bounds(second.timerange)).toEqual({ start: T0 - 58 * MINUTE, end: T0 + 2 * MINUTE });
    second.engine.dispose();
  });
});

describe('a host without a clock', () => {
  test('resolves each page against the time it opens', async () => {
    const first = await openPage(null, LAST_30M);
    first.engine.dispose();

    setNow(T0 + 5 * MINUTE);
    const second = await openPage(null, LAST_30M);
    expect(bounds(second.timerange)).toEqual({ start: T0 - 25 * MINUTE, end: T0 + 5 * MINUTE });
    second.engine.dispose();
  });
});
