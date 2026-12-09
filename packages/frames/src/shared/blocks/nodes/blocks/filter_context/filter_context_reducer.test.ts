import { firstValueFrom } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Filter, FilterAPI } from '../../../runtime/filter_context.ts';
import { useFilterContext } from '../../../runtime/filter_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

function serializeFilters(filters: Filter[]) {
  return filters.map(({ expression, label, tables }) => ({
    expression:
      typeof expression === 'string'
        ? expression
        : 'sql' in expression
          ? expression.sql
          : JSON.stringify(expression),
    ...(label !== undefined ? { label } : {}),
    ...(tables !== undefined ? { tables } : {}),
  }));
}

/**
 * Helper block: captures the active FilterAPI into the test scope and
 * optionally registers a filter on mount. Renders nothing meaningful — its
 * only side effect is publishing the API for the surrounding test to
 * assert against.
 */
function makeCaptureBlock(captured: { api?: FilterAPI; addOnMount?: Filter }) {
  return {
    reduce: () => {
      const api = useAsyncValue(useFilterContext());
      useEffect(() => {
        if (api) {
          captured.api = api;
          if (captured.addOnMount) {
            const handle = api.add(captured.addOnMount);
            return () => api.remove(handle);
          }
        }
        return undefined;
      }, [api]);
      return elementResult({ '@element/capture': {} });
    },
  };
}

describe('@block/filter_context', () => {
  test('exposes a FilterAPI to descendants', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    await renderAndSettle(engine, {
      '@block/filter_context': {
        '@block/capture': {},
      },
    });

    expect(captured.api).toBeDefined();
    const own = await firstValueFrom(captured.api!.ownEntries$);
    expect(own).toEqual([]);
    engine.dispose();
  });

  test('descendant registrations flow through allFilters$', async () => {
    const captured: {
      api?: FilterAPI;
      addOnMount?: Filter;
    } = {
      addOnMount: { expression: 'service = 1', label: 'service' },
    };
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    await renderAndSettle(engine, {
      '@block/filter_context': {
        '@block/capture': {},
      },
    });

    const all = await firstValueFrom(captured.api!.allFilters$);
    expect(serializeFilters(all)).toEqual([{ expression: 'service = 1', label: 'service' }]);
    engine.dispose();
  });

  // The block is a boundary, not a rewriter: a filter's `tables` reaches it
  // from whoever built it and passes through byte-for-byte.
  test('passes a registered filter through with its own scope untouched', async () => {
    const captured: {
      api?: FilterAPI;
      addOnMount?: Filter;
    } = {
      addOnMount: { expression: 'env = prod', tables: ['spans'] },
    };
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    await renderAndSettle(engine, {
      '@block/filter_context': {
        '@block/capture': {},
      },
    });

    const all = await firstValueFrom(captured.api!.allFilters$);
    expect(serializeFilters(all)).toEqual([{ expression: 'env = prod', tables: ['spans'] }]);

    const own = await firstValueFrom(captured.api!.ownEntries$);
    expect(serializeFilters(own.map((entry) => entry.filter))).toEqual([
      { expression: 'env = prod', tables: ['spans'] },
    ]);
    engine.dispose();
  });

  test('nested filter_context unions parent and child filters in allFilters$', async () => {
    const inner: { api?: FilterAPI; addOnMount?: Filter } = {
      addOnMount: { expression: 'a = 1' },
    };
    const outer: { api?: FilterAPI; addOnMount?: Filter } = {
      addOnMount: { expression: 'b = 2' },
    };
    const engine = await createTestEngine({
      '@block/capture_outer': makeCaptureBlock(outer),
      '@block/capture_inner': makeCaptureBlock(inner),
    });

    await renderAndSettle(engine, {
      '@block/filter_context': {
        '@block/stack': {
          direction: 'vertical',
          items: [
            { '@block/capture_outer': {} },
            {
              '@block/filter_context': {
                '@block/capture_inner': {},
              },
            },
          ],
        },
      },
    });

    // The inner capture sees the outer registration plus its own.
    const innerAll = await firstValueFrom(inner.api!.allFilters$);
    expect(serializeFilters(innerAll)).toEqual([{ expression: 'b = 2' }, { expression: 'a = 1' }]);

    // The outer capture only sees its own scope (no leak from child).
    const outerAll = await firstValueFrom(outer.api!.allFilters$);
    expect(serializeFilters(outerAll)).toEqual([{ expression: 'b = 2' }]);

    engine.dispose();
  });
});
