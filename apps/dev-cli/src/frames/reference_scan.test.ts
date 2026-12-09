import { describe, expect, it } from 'vitest';
import { scanPackReferences, type ReferenceScan } from './reference_scan.ts';

const json = (value: unknown): string => JSON.stringify(value);

const FRAMES = ['app', 'app/services/{ServiceName}', 'other'];

/** Each fixture directory holds an `index.frame.json`, which hosts its files. */
const FRAMES_OF = {
  frames: FRAMES,
  hostsOf: (path: string): string[] => [path.slice('@frames/'.length, path.lastIndexOf('/'))],
  frameOf: (route: string): string | undefined =>
    FRAMES.includes(route) ? route : route.startsWith('app/services/') ? FRAMES[1] : undefined,
};

const TEMPLATES = {
  path: '@frames/app/shared.templates.json',
  text: json({
    templates: {
      expressions: {
        errors: { reference: { '@expr/query': { from: 'error_spans' } } },
        picked: { reference: { '@expr/get': 'choice.Table' } },
      },
      blocks: {
        latency: {
          partial: {
            parameters: { type: 'object', properties: { source: {} } },
            template: { '@block/plot': { from: 'latency_series' } },
          },
        },
      },
    },
  }),
};

/** The names each frame reads, sorted, with their vias, and the dynamic kinds. */
function serialize(scans: Map<string, ReferenceScan>) {
  return {
    frames: Object.fromEntries(
      [...scans].map(([frame, scan]) => [
        frame,
        {
          references: [...new Set(scan.references.map(({ name, via }) => `${name} ${via}`))].sort(),
          dynamic: scan.dynamic.map(({ kind, pointer }) => `${kind} ${pointer}`),
        },
      ]),
    ),
    unresolved: [...scans].flatMap(([frame, scan]) =>
      scan.unresolved.map(({ kind, value }) => `${frame} ${kind} ${value}`),
    ),
  };
}

describe('scanPackReferences', () => {
  it('reads a template body in the view of the frame that uses it', () => {
    const scan = scanPackReferences(
      [
        TEMPLATES,
        {
          path: '@frames/app/services/{ServiceName}/index.page.json',
          text: json({
            page: {
              '@block/column': [
                {
                  '@block/table': {
                    from: { '@expr/use': '../../shared.templates.json#/expr/errors' },
                  },
                },
                {
                  '@block/use': {
                    ref: '@frames/app/shared.templates.json#/block/latency',
                    params: { source: 'traces' },
                  },
                },
              ],
            },
          }),
        },
      ],
      FRAMES_OF,
    );
    expect(serialize(scan).frames['app/services/{ServiceName}']).toEqual({
      // `object` is the parameter schema's `type`.
      references: ['error_spans from', 'latency_series from', 'object value', 'traces value'],
      dynamic: [],
    });
    // The template file's owner reads the bodies once more in its own scan.
    expect(serialize(scan).frames.app!.references).toEqual(
      expect.arrayContaining(['error_spans from', 'latency_series from']),
    );
  });

  it('reads a `@block/frame` child in the view of the frame its route names', () => {
    const scan = scanPackReferences(
      [
        {
          path: '@frames/other/index.page.json',
          text: json({
            page: {
              '@block/column': [
                {
                  '@block/frame': {
                    route: 'app/services/checkout',
                    '@block/table': { from: 'spans' },
                  },
                },
                {
                  '@block/frame': {
                    frame_id: { '@expr/handlebars': '{{owner}}/+/detections' },
                    block: { '@block/table': { from: 'detections' } },
                  },
                },
                { '@block/table': { from: 'logs' } },
              ],
            },
          }),
        },
      ],
      FRAMES_OF,
    );
    expect(serialize(scan)).toEqual({
      frames: {
        app: { references: ['detections from'], dynamic: [] },
        'app/services/{ServiceName}': {
          references: ['detections from', 'spans from'],
          dynamic: [],
        },
        other: { references: ['detections from', 'logs from'], dynamic: [] },
      },
      unresolved: ['other frame {"@expr/handlebars":"{{owner}}/+/detections"}'],
    });
  });

  it('reads a workflow guide and its Markdown cells in the view of every frame', () => {
    const guide = 'Reads `logs`.\n\n```block\n{"@block/table":{"from":"alert_rows"}}\n```\n';
    const scan = scanPackReferences(
      [
        {
          path: '@frames/other/detectors.workflows.json',
          text: json({ workflows: { errors: { guide, execute: { steps: [] } } } }),
        },
      ],
      FRAMES_OF,
    );
    expect(serialize(scan).frames.app).toEqual({
      references: ['alert_rows from'],
      dynamic: [],
    });
  });

  it('marks a `from` whose value the scan cannot resolve as dynamic', () => {
    const scan = scanPackReferences(
      [
        TEMPLATES,
        {
          path: '@frames/other/index.page.json',
          text: json({
            page: {
              '@block/context': {
                extend: { facts: { '@expr/query': { from: 'facts_table' } } },
                '@block/column': [
                  { '@block/table': { from: { '@expr/get': 'facts' } } },
                  { '@block/table': { from: { '@expr/get': 'facts.Table' } } },
                  { '@block/table': { from: { '@expr/url_state': 'table' } } },
                  {
                    '@block/table': {
                      from: { '@expr/use': '@frames/app/shared.templates.json#/expr/picked' },
                    },
                  },
                  {
                    '@block/table': {
                      from: { '@expr/use': '@frames/app/missing.templates.json#/expr/x' },
                    },
                  },
                ],
              },
            },
          }),
        },
      ],
      FRAMES_OF,
    );
    const items = '/page/@block~1context/@block~1column';
    expect(serialize(scan).frames.other!.dynamic).toEqual([
      `@expr/get ${items}/1/@block~1table/from`,
      `@expr/url_state ${items}/2/@block~1table/from`,
      '@expr/get /templates/expressions/picked/reference',
    ]);
    expect(serialize(scan).unresolved).toEqual([
      'other template @frames/app/missing.templates.json#/expr/x',
    ]);
  });
});
