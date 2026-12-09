import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../../document/page_document_kind.ts';
import { FrameValidationError } from '../../store/frame_store_errors.ts';
import { validatePageDefinition } from '../../store/validate_page_definition.ts';
import { MergedDocument } from '../../document/merged_document.ts';

/**
 * Authored node inputs must reject properties they don't declare, so a typo is
 * an error rather than a silently ignored key — and props whose effect another
 * prop silently overrides must reject the pair, so an inert setting is an error
 * rather than a no-op.
 *
 * Covers `@block/option`, `@block/grid`, `@block/tabs`, the colour-scale bags
 * shared by `@block/plot` and the hierarchy blocks, plus `@block/switch`
 * (already sealed) as a guard against an over-broad seal.
 */

function verdict(page: unknown): 'accept' | 'reject' {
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

/** Wrap a block node so it sits in a normal page position. */
const inColumn = (node: unknown) => ({ '@block/column': { items: [node] } });

const OPTION_BAG = { options: [{ value: 'A' }] };
const TABS = { a: { title: 'A', '@block/text': 'x' } };

const CASES: Record<string, unknown> = {
  // `@block/option` — each variant's bag is sealed, and the tagged union
  // rejects keys next to the variant.
  'option/single: valid': inColumn({ '@block/option': { single: OPTION_BAG } }),
  'option/single: typo': inColumn({ '@block/option': { single: { ...OPTION_BAG, bogus: 1 } } }),
  'option/multiple: valid': inColumn({ '@block/option': { multiple: OPTION_BAG } }),
  'option/multiple: typo': inColumn({
    '@block/option': { multiple: OPTION_BAG, bogus: 1 },
  }),

  // `@block/grid` — a plain props object. `@block/tabs` — a variant whose arm
  // is sealed alongside the wrapper that selects it.
  'grid: valid': { '@block/grid': { items: [] } },
  'grid: typo': { '@block/grid': { items: [], bogus: 1 } },
  'tabs: valid': { '@block/tabs': { tabs: { items: TABS } } },
  'tabs: typo beside the arm': { '@block/tabs': { tabs: { items: TABS }, bogus: 1 } },
  'tabs: typo inside the arm': { '@block/tabs': { tabs: { items: TABS, bogus: 1 } } },

  // `@block/graph`'s layout — authored snake_case; the element's camelCase
  // spelling belongs to `@element/graph` and must not be accepted here.
  'graph layout: valid': {
    '@block/graph': { from: 't', source: 's', target: 'g', layout: { node_style: 'circle' } },
  },
  'graph layout: camelCase': {
    '@block/graph': { from: 't', source: 's', target: 'g', layout: { nodeStyle: 'circle' } },
  },
  'graph layout: typo': {
    '@block/graph': { from: 't', source: 's', target: 'g', layout: { algorythm: 'tree' } },
  },

  // Already sealed before this change — guards against an over-broad seal.
  'switch: valid': inColumn({ '@block/switch': { k: { a: 'A' } } }),
  'switch: typo': inColumn({ '@block/switch': { k: { a: 'A' }, bogus: { b: 'B' } } }),
};

describe('authored input sealing', () => {
  it('rejects undeclared properties on node inputs', () => {
    expect(
      Object.fromEntries(Object.entries(CASES).map(([n, page]) => [n, verdict(page)])),
    ).toEqual({
      'option/single: valid': 'accept',
      'option/single: typo': 'reject',
      'option/multiple: valid': 'accept',
      'option/multiple: typo': 'reject',

      'grid: valid': 'accept',
      'grid: typo': 'reject',
      'tabs: valid': 'accept',
      'tabs: typo beside the arm': 'reject',
      'tabs: typo inside the arm': 'reject',

      'graph layout: valid': 'accept',
      'graph layout: camelCase': 'reject',
      'graph layout: typo': 'reject',

      'switch: valid': 'accept',
      'switch: typo': 'reject',
    });
  });
});

/** A single-mark plot / a treemap, each carrying the given `scales` bag. */
const plotWith = (scales: unknown) => ({
  '@block/plot': { line_y: { from: 't', y: 'avg(d)', scales } },
});
const treemapWith = (scales: unknown) => ({
  '@block/treemap': { from: 't', group: 'g', value: 'v', scales },
});

const SCALE_CASES: Record<string, unknown> = {
  // Both families draw their colour options from one shared bag, so a typo is
  // caught identically whichever chart it is authored on.
  'plot color: valid': plotWith({ color: { scheme: 'blues' } }),
  'plot color: typo': plotWith({ color: { schmee: 'blues' } }),
  'plot legend: valid': plotWith({ color: { legend: { position: 'top' } } }),
  'plot legend: typo': plotWith({ color: { legend: { positon: 'top' } } }),
  'treemap color: valid': treemapWith({ color: { scheme: 'blues' } }),
  'treemap color: typo': treemapWith({ color: { schmee: 'blues' } }),
  'treemap value: valid': treemapWith({ value: { format: 'bytes' } }),
  'treemap value: typo': treemapWith({ value: { formatt: 'bytes' } }),

  // A named palette is a `range`, so it is authorable wherever a range is —
  // which the hierarchy families previously were not.
  'plot palette range': plotWith({ color: { range: { palette: 'severity' } } }),
  'treemap palette range': treemapWith({ color: { range: { palette: 'severity' } } }),

  // `share` pools colours across charts; anything that pins them outright makes
  // the pooling unreachable, so the pair is rejected rather than silently
  // dropping the sharing.
  'plot share: alone': plotWith({ color: { share: 'breakdown' } }),
  'plot share: with scheme': plotWith({ color: { share: 'breakdown', scheme: 'blues' } }),
  'plot share: with domain': plotWith({ color: { share: 'breakdown', domain: ['a'] } }),
  'plot share: with range': plotWith({ color: { share: 'breakdown', range: ['#fff'] } }),
  'treemap share: alone': treemapWith({ color: { share: 'breakdown' } }),
  'treemap share: with scheme': treemapWith({ color: { share: 'breakdown', scheme: 'blues' } }),

  // A hierarchy authors its colour family outright, unlike a plot (which infers
  // it and authors only the binning) — so the wider `type` stays accepted.
  'treemap type: linear': treemapWith({ color: { type: 'linear' } }),
};

describe('colour scale constraints', () => {
  it('seals the colour bags and rejects a `share` that another option pins over', () => {
    expect(
      Object.fromEntries(Object.entries(SCALE_CASES).map(([n, page]) => [n, verdict(page)])),
    ).toEqual({
      'plot color: valid': 'accept',
      'plot color: typo': 'reject',
      'plot legend: valid': 'accept',
      'plot legend: typo': 'reject',
      'treemap color: valid': 'accept',
      'treemap color: typo': 'reject',
      'treemap value: valid': 'accept',
      'treemap value: typo': 'reject',

      'plot palette range': 'accept',
      'treemap palette range': 'accept',

      'plot share: alone': 'accept',
      'plot share: with scheme': 'reject',
      'plot share: with domain': 'reject',
      'plot share: with range': 'reject',
      'treemap share: alone': 'accept',
      'treemap share: with scheme': 'reject',

      'treemap type: linear': 'accept',
    });
  });
});

const DRAWER = { '@block/drawer': { title: 'T', '@block/text': 'body' } };
const NODES = { from: 'n', id: 'id' };

/**
 * Options that only mean something alongside another. Each is authored inside
 * the thing it modifies rather than beside it, so the combination the reducer
 * would drop on the floor has no spelling at all — and the sibling form that
 * used to express it is now an undeclared property.
 *
 * The exception is a pair with no parent to nest under (`click` vs `link`,
 * `share` vs the props that pin colours): peer alternatives, where the schema
 * states the exclusion instead.
 */
const DEPENDENCY_CASES: Record<string, unknown> = {
  // A vertex is clickable only when it has a metadata row behind it, so the
  // activator hangs off the `nodes` slot that supplies that row.
  'graph click: on nodes': {
    '@block/graph': { from: 't', source: 's', target: 'g', nodes: { ...NODES, click: DRAWER } },
  },
  'graph click: as a sibling of nodes': {
    '@block/graph': { from: 't', source: 's', target: 'g', nodes: NODES, click: DRAWER },
  },
  'graph click: without nodes': {
    '@block/graph': { from: 't', source: 's', target: 'g', click: DRAWER },
  },
  'graph nodes: without click': {
    '@block/graph': { from: 't', source: 's', target: 'g', nodes: NODES },
  },

  // The placeholder belongs to the search input, so it is authored inside the
  // prop that raises one. The object form must carry it — `{}` would otherwise
  // be a second spelling of `true`.
  'facet search: enabled': inColumn({ '@block/facet': { field: 'f', searchable: true } }),
  'facet search: with placeholder': inColumn({
    '@block/facet': { field: 'f', searchable: { placeholder: 'p' } },
  }),
  'facet search: object without placeholder': inColumn({
    '@block/facet': { field: 'f', searchable: {} },
  }),
  'facet search: placeholder as a sibling': inColumn({
    '@block/facet': { field: 'f', searchable: true, placeholder: 'p' },
  }),

  // A partial fill needs a share to be partial of — stated by nesting the
  // origin inside `fill` rather than as a rule between two sibling props, so
  // positioning a fill you don't have is unrepresentable.
  'waffle fill: bare column': { '@block/waffle': { from: 't', entity: 'e', fill: 'share' } },
  'waffle fill: with origin': {
    '@block/waffle': { from: 't', entity: 'e', fill: { expression: 'share', origin: 'center' } },
  },
  'waffle fill: object without origin': {
    '@block/waffle': { from: 't', entity: 'e', fill: { expression: 'share' } },
  },
  'waffle fill: old sibling prop': {
    '@block/waffle': { from: 't', entity: 'e', fill_from: 'center' },
  },

  // A row trigger is exactly one arm; `peek` is the arm that takes both halves.
  'row trigger: click': { '@block/table': { from: 't', row_trigger: { click: DRAWER } } },
  'row trigger: link': { '@block/table': { from: 't', row_trigger: { link: { to: '/a' } } } },
  'row trigger: peek': {
    '@block/table': { from: 't', row_trigger: { peek: { click: DRAWER, link: { to: '/a' } } } },
  },
  'row trigger: peek without a link': {
    '@block/table': { from: 't', row_trigger: { peek: { click: DRAWER } } },
  },
  'row trigger: two arms': {
    '@block/table': { from: 't', row_trigger: { click: DRAWER, link: { to: '/a' } } },
  },
  'row trigger: arm chosen by a case': {
    '@block/waffle': {
      from: 't',
      entity: 'e',
      cell_trigger: {
        '@expr/case': {
          lookup: {
            from: { '@expr/get': 'mode' },
            cases: { drawer: { click: DRAWER } },
            default: { link: { to: '/a' } },
          },
        },
      },
    },
  },
  'row trigger: case branch that is not an arm': {
    '@block/waffle': {
      from: 't',
      entity: 'e',
      cell_trigger: {
        '@expr/case': {
          lookup: { from: { '@expr/get': 'mode' }, default: { navigate: '/a' } },
        },
      },
    },
  },
  'row trigger: click as a table prop': { '@block/table': { from: 't', click: DRAWER } },
  'row trigger: link as a waffle prop': {
    // `link` is the panel's title link, which takes no row-link `label`.
    '@block/waffle': { from: 't', entity: 'e', link: { to: { url: '/a', label: 'Open' } } },
  },

  // Exactly one discriminant, at least one case — as `@expr/case` already pins.
  'case: one discriminant': inColumn({
    '@block/case': { lookup: { from: { '@expr/get': 'k' }, cases: { a: { '@block/text': 'x' } } } },
  }),
  'case: two discriminants': inColumn({
    '@block/case': { a: { x: { '@block/text': '1' } }, b: { y: { '@block/text': '2' } } },
  }),
  'case: no discriminant': inColumn({ '@block/case': {} }),
  'case: empty case map': inColumn({
    '@block/case': { lookup: { from: { '@expr/get': 'k' }, cases: {} } },
  }),

  // A bucket count only the data-derived binning families read, so it rides
  // inside the family. `threshold` counts its own domain and has no such form.
  'color buckets: bare family': plotWith({ color: { type: 'quantize' } }),
  'color buckets: quantize with n': plotWith({ color: { type: { quantize: { n: 5 } } } }),
  'color buckets: quantize without n': plotWith({ color: { type: { quantize: {} } } }),
  'color buckets: threshold with n': plotWith({ color: { type: { threshold: { n: 5 } } } }),
  'color buckets: n as a sibling': plotWith({ color: { type: 'quantize', n: 5 } }),
  'color buckets: n without type': plotWith({ color: { n: 5 } }),
};

const EXPR = { '@expr/get_context': 'v' };

/**
 * Slots that take a literal or an expression. These were literal-only while
 * their siblings on other blocks were already bindable — a `size` you cannot
 * drive from a `@block/switch` is the same inconsistency as a `format` you
 * cannot.
 */
const EXPRESSIBLE_CASES: Record<string, unknown> = {
  'md size: expression': { '@block/md': { text: 'x', size: EXPR } },
  'md size: literal': { '@block/md': { text: 'x', size: 'lg' } },
  'md size: not a size': { '@block/md': { text: 'x', size: 'enormous' } },

  'table compact: expression': { '@block/table': { from: 't', compact: EXPR } },
  'table compact: literal': { '@block/table': { from: 't', compact: true } },

  'waffle limit: expression': { '@block/waffle': { from: 't', entity: 'e', limit: EXPR } },
  'waffle limit: literal': { '@block/waffle': { from: 't', entity: 'e', limit: 100 } },
  'waffle limit: not a number': { '@block/waffle': { from: 't', entity: 'e', limit: 'lots' } },
  'waffle cell_gap: expression': { '@block/waffle': { from: 't', entity: 'e', cell_gap: EXPR } },
};

describe('expressible slots', () => {
  it('takes a literal or an expression, and still checks the literal', () => {
    expect(
      Object.fromEntries(Object.entries(EXPRESSIBLE_CASES).map(([n, page]) => [n, verdict(page)])),
    ).toEqual({
      'md size: expression': 'accept',
      'md size: literal': 'accept',
      'md size: not a size': 'reject',

      'table compact: expression': 'accept',
      'table compact: literal': 'accept',

      'waffle limit: expression': 'accept',
      'waffle limit: literal': 'accept',
      'waffle limit: not a number': 'reject',
      'waffle cell_gap: expression': 'accept',
    });
  });
});

describe('dependent props', () => {
  it('rejects a prop whose precondition is absent', () => {
    expect(
      Object.fromEntries(Object.entries(DEPENDENCY_CASES).map(([n, page]) => [n, verdict(page)])),
    ).toEqual({
      'graph click: on nodes': 'accept',
      'graph click: as a sibling of nodes': 'reject',
      'graph click: without nodes': 'reject',
      'graph nodes: without click': 'accept',

      'facet search: enabled': 'accept',
      'facet search: with placeholder': 'accept',
      'facet search: object without placeholder': 'reject',
      'facet search: placeholder as a sibling': 'reject',

      'waffle fill: bare column': 'accept',
      'waffle fill: with origin': 'accept',
      'waffle fill: object without origin': 'reject',
      'waffle fill: old sibling prop': 'reject',

      'row trigger: click': 'accept',
      'row trigger: link': 'accept',
      'row trigger: peek': 'accept',
      'row trigger: peek without a link': 'reject',
      'row trigger: two arms': 'reject',
      'row trigger: arm chosen by a case': 'accept',
      'row trigger: case branch that is not an arm': 'reject',
      'row trigger: click as a table prop': 'reject',
      'row trigger: link as a waffle prop': 'reject',

      'case: one discriminant': 'accept',
      'case: two discriminants': 'reject',
      'case: no discriminant': 'reject',
      'case: empty case map': 'reject',

      'color buckets: bare family': 'accept',
      'color buckets: quantize with n': 'accept',
      'color buckets: quantize without n': 'reject',
      'color buckets: threshold with n': 'reject',
      'color buckets: n as a sibling': 'reject',
      'color buckets: n without type': 'reject',
    });
  });
});
