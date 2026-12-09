import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { TemplateExpression } from '@noemata/frames-schema/effects/template_expression.ts';
import { filterFromSQL } from '../filter_context.ts';
import { buildFieldFilter } from '../use_field_filter.ts';
import { buildStandaloneBlock } from './build_standalone_block.ts';
import type { NodeCapture, NodeCaptureRead } from './node_capture.ts';

const FRAGMENT = { '@block/text': 'hello' };

function capture(overrides?: Partial<NodeCapture>): NodeCapture {
  return {
    nodeId: '$/0',
    source: { path: '@frames/test.page.json', line: 3 },
    fragment: FRAGMENT,
    reads: [],
    localTemplates: {},
    ...overrides,
  };
}

function read(overrides?: Partial<NodeCaptureRead>): NodeCaptureRead {
  return {
    key: 'greeting',
    scope: 'external',
    kind: 'binding',
    value: { available: true, current: 'hello' },
    ...overrides,
  };
}

describe('buildStandaloneBlock', () => {
  test('a capture without crossing edges returns the bare fragment', () => {
    expect(buildStandaloneBlock(capture())).toEqual({ block: FRAGMENT, warnings: [] });
  });

  test('internal reads need no materialization', () => {
    const result = buildStandaloneBlock(
      capture({ reads: [read({ scope: 'internal', value: undefined })] }),
    );
    expect(result).toEqual({ block: FRAGMENT, warnings: [] });
  });

  test('a borrowed frame is re-established as a frame id', () => {
    const result = buildStandaloneBlock(capture({ frame: { frameId: 'services/checkout' } }));
    expect(result.block).toEqual({
      '@block/context': { frame: { frame_id: 'services/checkout' }, '@block/text': 'hello' },
    });
  });

  test('a segment-encoded frame id travels verbatim, not re-encoded', () => {
    const frameId = 'services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder';
    const result = buildStandaloneBlock(capture({ frame: { frameId } }));
    expect(result.block).toEqual({
      '@block/context': { frame: { frame_id: frameId }, '@block/text': 'hello' },
    });
  });

  describe('authoring mode carries declarations', () => {
    test('a binding re-declares its @expr/state as-is, staying writable and live', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({ key: 'greeting', expression: { '@expr/state': 'hello' } }),
            read({ key: 'limit', expression: { '@expr/state': { defaults: 25 } } }),
          ],
        }),
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/context': {
          extend: {
            greeting: { '@expr/state': 'hello' },
            limit: { '@expr/state': { defaults: 25 } },
          },
          '@block/text': 'hello',
        },
      });
    });

    test('a computed edge re-declares its expression as-is', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({
              key: 'summary',
              kind: 'computed',
              expression: { '@expr/query': 'SELECT count() FROM spans' },
              value: undefined,
            }),
          ],
        }),
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/context': {
          extend: { summary: { '@expr/query': 'SELECT count() FROM spans' } },
          '@block/text': 'hello',
        },
      });
    });

    test('an unrecoverable declaration falls back to a value seed and warns', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [read({ key: 'service', value: { available: true, current: 'payments' } })],
        }),
      );
      expect(result.block).toEqual({
        '@block/context': { extend: { service: 'payments' }, '@block/text': 'hello' },
      });
      expect(result.warnings).toEqual([
        'The declaration for context key "service" could not be recovered; ' +
          'the copy seeds its current value and will not stay live.',
      ]);
    });

    test('an unrecoverable structured binding seeds @expr/state defaults and warns', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [read({ key: 'selection', value: { available: true, current: { id: 'a' } } })],
        }),
      );
      expect(result.block).toEqual({
        '@block/context': {
          extend: { selection: { '@expr/state': { defaults: { id: 'a' } } } },
          '@block/text': 'hello',
        },
      });
      expect(result.warnings).toEqual([
        'The declaration for context key "selection" could not be recovered; ' +
          'the copy seeds its current value and will not stay live.',
      ]);
    });
  });

  describe('notebook mode freezes values', () => {
    test('a writable binding seeds its on-screen value, ignoring the carried expression', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({
              key: 'greeting',
              expression: { '@expr/state': 'declared' },
              value: { available: true, current: 'onscreen' },
            }),
            read({ key: 'limit', value: { available: true, current: 25 } }),
          ],
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/context': {
          extend: { greeting: 'onscreen', limit: 25 },
          '@block/text': 'hello',
        },
      });
    });

    test('a computed edge freezes to a read-only literal, ignoring the carried expression', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({
              key: 'summary',
              kind: 'computed',
              expression: { '@expr/query': 'SELECT count() FROM spans' },
              value: { available: true, current: 42 },
            }),
            read({
              key: 'row',
              kind: 'computed',
              value: { available: true, current: { id: 'a' } },
            }),
          ],
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/context': {
          extend: {
            summary: { '@expr/literal': 42 },
            row: { '@expr/literal': { id: 'a' } },
          },
          '@block/text': 'hello',
        },
      });
    });

    test('a structured binding becomes @expr/state defaults', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [read({ key: 'selection', value: { available: true, current: { id: 'a' } } })],
        }),
        { mode: 'notebook' },
      );
      expect(result.block).toEqual({
        '@block/context': {
          extend: { selection: { '@expr/state': { defaults: { id: 'a' } } } },
          '@block/text': 'hello',
        },
      });
    });

    test('a cold dependency read carrying only an expression drops silently', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({
              key: 'label',
              kind: 'computed',
              expression: { '@expr/handlebars': 'x' },
              value: { available: true, current: 'X' },
            }),
            read({
              key: 'base',
              kind: 'computed',
              expression: { '@expr/query': 'SELECT 1' },
              value: undefined,
            }),
          ],
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/context': {
          extend: { label: { '@expr/literal': 'X' } },
          '@block/text': 'hello',
        },
      });
    });
  });

  describe('value carrying edge cases', () => {
    test('an unavailable value is dropped with a warning', () => {
      const result = buildStandaloneBlock(
        capture({ reads: [read({ value: { available: false } })] }),
        { mode: 'notebook' },
      );
      expect(result.block).toEqual(FRAGMENT);
      expect(result.warnings).toEqual([
        'The value for context key "greeting" was not available at capture time; ' +
          'the copied block may not be self-contained.',
      ]);
    });

    test('a non-serializable value is dropped with a warning', () => {
      const result = buildStandaloneBlock(
        capture({ reads: [read({ value: { available: true, current: new Map() } })] }),
        { mode: 'notebook' },
      );
      expect(result.block).toEqual(FRAGMENT);
      expect(result.warnings).toEqual([
        'The value for context key "greeting" is not serializable and was dropped.',
      ]);
    });

    test('non-JSON leaves adjust per field instead of dropping the whole binding', () => {
      // A query row's timestamp column (a `Date`) must not discard the entire
      // row binding — e.g. `@block/foreach`'s `$row` — from the copy.
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({
              key: '$item',
              value: {
                available: true,
                current: {
                  service: 'checkout',
                  last_seen: new Date('2026-01-01T00:00:00.000Z'),
                  count: 42n,
                  handler: () => {},
                },
              },
            }),
          ],
        }),
        { mode: 'notebook' },
      );
      expect(result.block).toEqual({
        '@block/context': {
          extend: {
            $item: {
              '@expr/state': {
                defaults: { service: 'checkout', last_seen: '2026-01-01T00:00:00.000Z', count: 42 },
              },
            },
          },
          '@block/text': 'hello',
        },
      });
      expect(result.warnings).toEqual([
        'Adjusted the captured value of context key "$item": ' +
          'converted $.last_seen, $.count to a JSON equivalent; dropped non-serializable $.handler.',
      ]);
    });
  });

  describe('agent mode captures the reader state and keeps computed edges live', () => {
    test('bindings freeze, computed edges carry their expression, the window pins', () => {
      const timerange = {
        from: 'now-15m',
        to: 'now',
        start: Date.UTC(2026, 0, 1, 0, 0, 0),
        end: Date.UTC(2026, 0, 1, 0, 15, 0),
      };
      const result = buildStandaloneBlock(
        capture({
          timerange,
          filters: [filterFromSQL("ServiceName = 'checkout'")],
          reads: [
            read({
              key: 'greeting',
              expression: { '@expr/state': 'declared' },
              value: { available: true, current: 'onscreen' },
            }),
            read({
              key: 'rows',
              kind: 'computed',
              expression: { '@expr/query': 'SELECT 1' },
              // A Map is not a JSON value, so the expression must be retained.
              value: { available: true, current: new Map() },
            }),
            read({
              key: 'cold',
              kind: 'computed',
              expression: { '@expr/query': 'SELECT 2' },
            }),
            read({ key: 'total', kind: 'computed', value: { available: true, current: 7 } }),
          ],
        }),
        { mode: 'agent' },
      );
      expect(result).toEqual({
        block: {
          '@block/context': {
            timerange: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:15:00.000Z' },
            filters: ["ServiceName = 'checkout'"],
            extend: {
              greeting: 'onscreen',
              rows: { '@expr/query': 'SELECT 1' },
              cold: { '@expr/query': 'SELECT 2' },
              total: { '@expr/literal': 7 },
            },
            '@block/text': 'hello',
          },
        },
        warnings: [],
      });
    });
  });

  describe('ambient filters', () => {
    const filters = [
      filterFromSQL("ServiceName = 'checkout'"),
      { ...filterFromSQL('Duration > 100'), label: 'slow', tables: ['traces'] },
      { ...filterFromSQL('StatusCode = 2'), disabled: true },
      buildFieldFilter({ column: 'http.status', value: 500, operator: 'neq', type: 'int64' }),
    ];

    test('a notebook copy writes the enabled filters as the `filters` option', () => {
      const result = buildStandaloneBlock(capture({ filters }), { mode: 'notebook' });
      expect(result).toEqual({
        block: {
          '@block/context': {
            filters: [
              "ServiceName = 'checkout'",
              { expression: 'Duration > 100', label: 'slow', tables: ['traces'] },
              { field: { column: 'http.status', value: 500, operator: 'neq', type: 'int64' } },
            ],
            ...FRAGMENT,
          },
        },
        warnings: [],
      });
    });

    test('a notebook copy leaves out a filter with no authored form and warns', () => {
      const node = { expression: q.uncached.bool(true), label: 'always' };
      const result = buildStandaloneBlock(capture({ filters: [node] }), { mode: 'notebook' });
      expect(result).toEqual({
        block: FRAGMENT,
        warnings: [
          'The active filter "always" cannot be written as an authored filter and was left out.',
        ],
      });
    });

    test('an authoring copy leaves filters to the paste destination without warning', () => {
      expect(buildStandaloneBlock(capture({ filters }))).toEqual({
        block: FRAGMENT,
        warnings: [],
      });
    });
  });

  describe('timerange', () => {
    test('a relative window stays live in authoring and pins in notebook', () => {
      const timerange = {
        start: Date.UTC(2026, 0, 1, 0, 0),
        end: Date.UTC(2026, 0, 1, 0, 15),
        from: 'now-15m',
        to: 'now',
      };
      // The `timerange` option seeds writably in `@block/context`, so a
      // timerange picker inside the copy keeps its setter.
      expect(buildStandaloneBlock(capture({ timerange })).block).toEqual({
        '@block/context': {
          timerange: { from: 'now-15m' },
          '@block/text': 'hello',
        },
      });
      expect(buildStandaloneBlock(capture({ timerange }), { mode: 'notebook' }).block).toEqual({
        '@block/context': {
          timerange: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:15:00.000Z' },
          '@block/text': 'hello',
        },
      });
    });

    test('an absolute window always pins', () => {
      const timerange = {
        start: Date.UTC(2026, 0, 1, 0, 0),
        end: Date.UTC(2026, 0, 1, 0, 15),
      };
      expect(buildStandaloneBlock(capture({ timerange })).block).toEqual({
        '@block/context': {
          timerange: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:15:00.000Z' },
          '@block/text': 'hello',
        },
      });
    });
  });

  describe('carried expressions inline templates', () => {
    test('agent mode inlines a local template that a computed edge references', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({
              key: 'rows',
              kind: 'computed',
              expression: { '@expr/use': '@frames/test.page.json#/expr/rows' },
              value: { available: true, current: new Map() },
            }),
          ],
          localTemplates: {
            '@frames/test.page.json#/expr/rows': {
              reference: { '@expr/query': 'SELECT 1' },
            },
          },
        }),
        { mode: 'agent' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/context': {
          extend: { rows: { '@expr/query': 'SELECT 1' } },
          '@block/text': 'hello',
        },
      });
    });

    test('authoring inlines a private helper in a carried expression', () => {
      const result = buildStandaloneBlock(
        capture({
          reads: [
            read({
              key: 'rows',
              kind: 'computed',
              expression: { '@expr/use': '@frames/test.page.json#/expr/rows' },
            }),
          ],
          localTemplates: {
            '@frames/test.page.json#/expr/rows': {
              reference: { '@expr/query': 'SELECT 1' },
            },
          },
        }),
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/context': {
          extend: { rows: { '@expr/query': 'SELECT 1' } },
          '@block/text': 'hello',
        },
      });
    });
  });

  describe('authoring carries private templates', () => {
    test('a private helper inlines into the copied source', () => {
      const fragment = {
        '@block/panel': {
          title: 'Status',
          '@block/use': '@frames/test.page.json#/block/badge',
        },
      };
      const result = buildStandaloneBlock(
        capture({
          fragment,
          localTemplates: {
            '@frames/test.page.json#/block/badge': {
              reference: { '@block/badge': { title: 'OK' } },
            },
          },
        }),
      );
      expect(result.block).toEqual({
        '@block/panel': { title: 'Status', '@block/badge': { title: 'OK' } },
      });
      expect(result.warnings).toEqual([]);
    });

    test('a surviving bare ref warns that it resolves against the rendering frame', () => {
      const fragment = { '@block/column': { items: [{ '@block/use': '#/block/badge' }] } };
      const result = buildStandaloneBlock(capture({ fragment }));
      expect(result.block).toEqual(fragment);
      expect(result.warnings).toEqual([
        'Could not capture private template "#/block/badge"; the copy requires its defining file.',
      ]);
    });

    test('a surviving bare lazy ref warns like a bare ref', () => {
      const fragment = { '@block/column': { items: [{ '@block/use_lazy': '#/block/badge' }] } };
      const result = buildStandaloneBlock(capture({ fragment }));
      expect(result.block).toEqual(fragment);
      expect(result.warnings).toEqual([
        'Could not capture private template "#/block/badge"; the copy requires its defining file.',
      ]);
    });

    test('a cross-file ref is portable and left alone', () => {
      const fragment = {
        '@block/column': {
          items: [{ '@block/use': '@frames/shared.templates.json#/block/badge' }],
        },
      };
      const result = buildStandaloneBlock(capture({ fragment }));
      expect(result.block).toEqual(fragment);
      expect(result.warnings).toEqual([]);
    });
  });

  describe('notebook inlines templates', () => {
    test('an unresolvable local template ref warns and stays a ref', () => {
      const fragment = {
        '@block/column': { items: [{ '@block/use': '#/block/badge' }] },
      };
      const result = buildStandaloneBlock(capture({ fragment }), { mode: 'notebook' });
      expect(result.block).toEqual(fragment);
      expect(result.warnings).toEqual([
        'Could not capture private template "#/block/badge"; the copy requires its defining file.',
      ]);
    });

    test('a reference template inlines verbatim', () => {
      const result = buildStandaloneBlock(
        capture({
          fragment: { '@block/column': { items: [{ '@block/use': '#/block/badge' }] } },
          localTemplates: {
            '#/block/badge': { reference: { '@block/badge': { title: 'OK' } } },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/column': { items: [{ '@block/badge': { title: 'OK' } }] },
      });
    });

    test('a lazy use of a local template inlines like a regular use', () => {
      const result = buildStandaloneBlock(
        capture({
          fragment: {
            '@block/column': {
              items: [{ '@block/use_lazy': '@frames/test.page.json#/block/badge' }],
            },
          },
          localTemplates: {
            '@frames/test.page.json#/block/badge': {
              reference: { '@block/badge': { title: 'OK' } },
            },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/column': { items: [{ '@block/badge': { title: 'OK' } }] },
      });
    });

    test('a partial template inlines as a context binding its params read-only', () => {
      const result = buildStandaloneBlock(
        capture({
          fragment: {
            '@block/column': {
              items: [{ '@block/use': { ref: '#/block/greeting', params: { name: 'checkout' } } }],
            },
          },
          localTemplates: {
            '#/block/greeting': {
              partial: {
                parameters: { type: 'object', properties: { name: { type: 'string' } } },
                template: { '@block/text': { text: { '@expr/get_context': 'name' } } },
              },
            },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/column': {
          items: [
            {
              '@block/context': {
                extend: { name: { '@expr/literal': 'checkout' } },
                '@block/text': { text: { '@expr/get_context': 'name' } },
              },
            },
          ],
        },
      });
    });

    test('an expression partial inlines as an @expr/context binding its params read-only', () => {
      const result = buildStandaloneBlock(
        capture({
          fragment: {
            '@block/text': {
              text: { '@expr/use': { ref: '#/expr/label', params: { name: 'checkout' } } },
            },
          },
          localTemplates: {
            '#/expr/label': {
              partial: {
                parameters: { type: 'object', properties: { name: { type: 'string' } } },
                template: { '@expr/get_context': 'name' },
              },
            },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/text': {
          text: {
            '@expr/context': {
              extend: { name: { '@expr/literal': 'checkout' } },
              '@expr/get_context': 'name',
            },
          },
        },
      });
    });

    test('a parameterless partial inlines as its bare body', () => {
      const result = buildStandaloneBlock(
        capture({
          fragment: { '@block/column': { items: [{ '@block/use': '#/block/note' }] } },
          localTemplates: {
            '#/block/note': {
              partial: {
                parameters: { type: 'object', properties: {} },
                template: { '@block/text': 'note' },
              },
            },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result.block).toEqual({
        '@block/column': { items: [{ '@block/text': 'note' }] },
      });
    });

    test('a shorthand use property is replaced in place by the inlined node', () => {
      const result = buildStandaloneBlock(
        capture({
          fragment: {
            '@block/tabs': {
              tabs: {
                items: { overview: { title: 'Overview', '@block/use': '#/block/body' } },
              },
            },
          },
          localTemplates: {
            '#/block/body': { reference: { '@block/text': 'body' } },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result.warnings).toEqual([]);
      expect(result.block).toEqual({
        '@block/tabs': {
          tabs: { items: { overview: { title: 'Overview', '@block/text': 'body' } } },
        },
      });
    });

    test('inlines operator references without interpreting pipeline positions', () => {
      const pipeline: TemplateExpression = {
        '@expr/pipeline': [{ '@expr/literal': '"hello"' }, { '@expr/use': '#/expr/format' }],
      };
      const result = buildStandaloneBlock(
        capture({
          fragment: { '@block/text': { text: { '@expr/use': '#/expr/message' } } },
          localTemplates: {
            '#/expr/message': { reference: pipeline },
            '#/expr/format': { reference: { '@expr/json_parse': {} } },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result).toEqual({
        block: {
          '@block/text': {
            text: {
              '@expr/pipeline': [{ '@expr/literal': '"hello"' }, { '@expr/json_parse': {} }],
            },
          },
        },
        warnings: [],
      });
    });

    test('inlines a sourced template invocation while retaining its source', () => {
      const source = { '@expr/literal': '"hello"' };
      const result = buildStandaloneBlock(
        capture({
          fragment: { '@block/text': { text: { '@expr/use': [source, '#parse'] } } },
          localTemplates: { '#/expr/parse': { reference: { '@expr/json_parse': {} } } },
        }),
        { mode: 'notebook' },
      );
      expect(result).toEqual({
        block: { '@block/text': { text: { '@expr/json_parse': [source, {}] } } },
        warnings: [],
      });
    });

    test('inlines parameterized operators in an invocation context', () => {
      const fragment = {
        '@block/text': {
          text: {
            '@expr/pipeline': [
              { '@expr/literal': '"hello"' },
              { '@expr/use': { ref: '#parse', params: { label: 'value' } } },
            ],
          },
        },
      };
      const result = buildStandaloneBlock(
        capture({
          fragment,
          localTemplates: {
            '#/expr/parse': {
              partial: {
                parameters: { type: 'object', properties: { label: { type: 'string' } } },
                template: { '@expr/json_parse': {} },
              },
            },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result).toEqual({
        block: {
          '@block/text': {
            text: {
              '@expr/pipeline': [
                { '@expr/literal': '"hello"' },
                {
                  '@expr/context': {
                    extend: { label: { '@expr/literal': 'value' } },
                    '@expr/json_parse': {},
                  },
                },
              ],
            },
          },
        },
        warnings: [],
      });
    });

    test('templates inline transitively, and cycles warn instead of recursing', () => {
      const result = buildStandaloneBlock(
        capture({
          fragment: { '@block/use': '#/block/outer' },
          localTemplates: {
            '#/block/outer': {
              reference: { '@block/box': { block: { '@block/use': '#/block/inner' } } },
            },
            '#/block/inner': { reference: { '@block/use': '#/block/outer' } },
          },
        }),
        { mode: 'notebook' },
      );
      expect(result.block).toEqual({
        '@block/box': { block: { '@block/use': '#/block/outer' } },
      });
      expect(result.warnings).toEqual([
        'Could not inline template "#/block/outer": it references itself.',
      ]);
    });

    test('a cross-file use ref is portable and left alone', () => {
      const fragment = {
        '@block/column': {
          items: [{ '@block/use': '@frames/shared.templates.json#/block/badge' }],
        },
      };
      const result = buildStandaloneBlock(capture({ fragment }), { mode: 'notebook' });
      expect(result.block).toEqual(fragment);
      expect(result.warnings).toEqual([]);
    });

    test.each(['authoring', 'notebook', 'agent'] as const)(
      '%s warns when parameter expressions prevent private template inlining',
      (mode) => {
        const ref = '@frames/source.page.json#/block/badge';
        const fragment = {
          '@block/use': { ref, params: { label: { '@expr/get_context': 'label' } } },
        };
        const result = buildStandaloneBlock(
          capture({
            fragment,
            localTemplates: {
              [ref]: {
                partial: {
                  parameters: { type: 'object', properties: { label: { type: 'string' } } },
                  template: { '@block/text': { text: { '@expr/get_context': 'label' } } },
                },
              },
            },
          }),
          { mode },
        );
        expect(result).toEqual({
          block: fragment,
          warnings: [
            `Template "${ref}" retains caller-scope parameter expressions and requires its defining file.`,
          ],
        });
      },
    );
  });

  test('frame, timerange and extend assemble into one flat preamble', () => {
    // Notebook mode: an absolute-pinned window plus a value-seeded binding.
    const result = buildStandaloneBlock(
      capture({
        frame: { frameId: 'services/checkout' },
        timerange: {
          start: Date.UTC(2026, 0, 1, 0, 0),
          end: Date.UTC(2026, 0, 1, 0, 15),
          from: 'now-15m',
          to: 'now',
        },
        reads: [read()],
      }),
      { mode: 'notebook' },
    );
    expect(result.warnings).toEqual([]);
    expect(result.block).toEqual({
      '@block/context': {
        frame: { frame_id: 'services/checkout' },
        timerange: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:15:00.000Z' },
        extend: { greeting: 'hello' },
        '@block/text': 'hello',
      },
    });
  });
});
