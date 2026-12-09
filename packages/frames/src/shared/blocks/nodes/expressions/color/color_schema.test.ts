import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { FrameValidationError } from '../../../../store/frame_store_errors.ts';
import { validatePageDefinition } from '../../../../store/validate_page_definition.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';

function verdict(color: unknown): 'accept' | 'reject' {
  const page = {
    '@block/table': {
      from: {
        '@expr/color': {
          from: { '@expr/data_table': [{ v: 1 }] },
          value: 'v',
          color,
        },
      },
    },
  };
  const doc = MergedDocument.fromText(pageDocumentKind, JSON.stringify({ title: 'T', page }), {
    path: '@frames/t.page.json',
    cached: testInterning.cached,
  });
  try {
    validatePageDefinition(doc, 'page');
    return 'accept';
  } catch (error) {
    if (FrameValidationError.is(error)) {
      return 'reject';
    }
    throw error;
  }
}

describe('@expr/color scale schema', () => {
  it('checks the domain each binned family needs, and the tone vocabulary', () => {
    const cases: Record<string, unknown> = {
      'threshold with domain': { type: 'threshold', domain: [0.75, 0.9] },
      'threshold without domain': { type: 'threshold' },
      'threshold with domain expression': {
        type: 'threshold',
        domain: { '@expr/get_context': 'limits' },
      },
      'quantize without domain': { type: 'quantize' },
      'quantize with [min, max]': { type: { quantize: { n: 4 } }, domain: [0, 1] },
      'quantize with three boundaries': { type: 'quantize', domain: [0, 1, 2] },
      'quantile with bucket count': { type: { quantile: { n: 2 } }, range: ['default', 'error'] },
      'quantile with domain': { type: 'quantile', domain: [0, 1] },
      'plot scheme name': { type: 'quantile', scheme: 'blues' },
      'CSS colour in range': { type: 'quantile', range: ['#ff0000'] },
      'scheme and range': { type: 'quantile', scheme: 'alert', range: ['error'] },
      'plot-only share': { type: 'quantile', share: 'x' },
    };
    expect(
      Object.fromEntries(Object.entries(cases).map(([name, scale]) => [name, verdict({ scale })])),
    ).toEqual({
      'threshold with domain': 'accept',
      'threshold without domain': 'reject',
      'threshold with domain expression': 'accept',
      'quantize without domain': 'accept',
      'quantize with [min, max]': 'accept',
      'quantize with three boundaries': 'reject',
      'quantile with bucket count': 'accept',
      'quantile with domain': 'reject',
      'plot scheme name': 'reject',
      'CSS colour in range': 'reject',
      'scheme and range': 'reject',
      'plot-only share': 'reject',
    });
  });
});

describe('@expr/color palette schema', () => {
  it('restricts alias targets to the entries of the named palette', () => {
    const cases: Record<string, unknown> = {
      'short form': 'outcome',
      'long form without unknown': { name: 'outcome', aliases: { failed: 'Error' } },
      'alias to another palette entry': { name: 'outcome', aliases: { failed: 'critical' } },
      'non-string alias target': { name: 'outcome', aliases: { failed: 1 } },
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, palette]) => [name, verdict({ palette })]),
      ),
    ).toEqual({
      'short form': 'accept',
      'long form without unknown': 'accept',
      'alias to another palette entry': 'reject',
      'non-string alias target': 'reject',
    });
  });
});
