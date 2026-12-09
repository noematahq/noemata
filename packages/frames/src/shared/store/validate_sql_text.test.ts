import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { validateSQLText } from './validate_sql_text.ts';

function docOf(page: unknown): MergedDocument<'frame_definition'> {
  return MergedDocument.fromText(frameDocumentKind, JSON.stringify({ page }), {
    path: '@frames/host/index.frame.json',
    cached: testInterning.cached,
  });
}

/** The pages under test keep their queries in one context entry, `q`. */
function pointersFor(query: unknown): string[] {
  const doc = docOf({ '@block/context': { extend: { q: query }, '@block/text': 'x' } });
  return validateSQLText(doc).map((issue) => issue.pointer);
}

const TEMPLATE = { '@expr/handlebars': "ApiRoute = '{{endpoint}}'" };

describe('validateSQLText', () => {
  it('reports text templates in every SQL text field, with pointers', () => {
    expect(
      pointersFor({
        '@expr/query': {
          from: 'spans',
          select: [{ as: { Route: TEMPLATE } }],
          where: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'endpoint' },
                cases: { 'All endpoints': '1' },
                default: TEMPLATE,
              },
            },
          },
          group_by: TEMPLATE,
        },
      }),
    ).toEqual([
      '/page/@block~1context/extend/q/@expr~1query/select/0/as/Route/@expr~1handlebars',
      '/page/@block~1context/extend/q/@expr~1query/where/@expr~1case/lookup/default/@expr~1handlebars',
      '/page/@block~1context/extend/q/@expr~1query/group_by/@expr~1handlebars',
    ]);
  });

  it('reports text templates in tagged subqueries, joins, CTEs and the operator form', () => {
    expect(
      pointersFor({
        '@expr/timeseries_query': [
          { '@expr/get': 'rows' },
          {
            with: { recent: { cte: { query: { from: 'spans', where: TEMPLATE } } } },
            left_join: {
              from: { unbound_query: { from: 'hosts', where: { '@expr/cel': "'a' + b" } } },
              on: 'true',
            },
            select: 'count()',
          },
        ],
      }),
    ).toEqual([
      '/page/@block~1context/extend/q/@expr~1timeseries_query/1/left_join/from/unbound_query/where/@expr~1cel',
      '/page/@block~1context/extend/q/@expr~1timeseries_query/1/with/recent/cte/query/where/@expr~1handlebars',
    ]);
  });

  it('reports text templates in the arms of a union level', () => {
    expect(
      pointersFor({
        '@expr/query': {
          union_all: [
            { query: { from: 'spans', where: TEMPLATE } },
            { unbound_query: { from: 'hosts', select: [{ as: { Route: TEMPLATE } }] } },
          ],
        },
      }),
    ).toEqual([
      '/page/@block~1context/extend/q/@expr~1query/union_all/0/query/where/@expr~1handlebars',
      '/page/@block~1context/extend/q/@expr~1query/union_all/1/unbound_query/select/0/as/Route/@expr~1handlebars',
    ]);
  });

  it('accepts bound parameters, fragment parameter values, and templates outside SQL text', () => {
    expect(
      pointersFor({
        '@expr/query': {
          from: { '@expr/handlebars': '{{table}}' },
          where: {
            sql: 'ApiRoute = {route:String} AND Host = {host:String}',
            parameters: { route: TEMPLATE },
          },
          select: [{ as: { Label: { '@expr/literal': "'{{not evaluated}}'" } } }],
          timerange: { start: { '@expr/handlebars': 'now-{{hours}}h' } },
        },
      }),
    ).toEqual([]);
  });

  it('reports text templates in a paired-query background, including an expression-valued one', () => {
    expect(
      pointersFor({
        '@expr/paired_query': {
          from: 'spans',
          select: { N: 'count()' },
          resolution: 'none',
          background: { '@expr/resolve': { select: { N: TEMPLATE } } },
        },
      }),
    ).toEqual([
      '/page/@block~1context/extend/q/@expr~1paired_query/background/@expr~1resolve/select/N/@expr~1handlebars',
    ]);
    expect(
      pointersFor({
        '@expr/paired_query': {
          from: 'spans',
          select: { N: 'count()' },
          resolution: 'low',
          background: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'mode' },
                cases: {
                  previous: {
                    timerange: { transform: { shift: { '@expr/handlebars': '{{shift}}' } } },
                  },
                },
                default: { select: { N: TEMPLATE } },
              },
            },
          },
        },
      }),
    ).toEqual([
      '/page/@block~1context/extend/q/@expr~1paired_query/background/@expr~1case/lookup/default/select/N/@expr~1handlebars',
    ]);
  });

  it('reports a nested query once, at its own fragment', () => {
    expect(
      pointersFor({
        '@expr/query': {
          from: { '@expr/query': { from: 'spans', where: TEMPLATE, select: 'count()' } },
          select: 'count()',
        },
      }),
    ).toEqual([
      '/page/@block~1context/extend/q/@expr~1query/from/@expr~1query/where/@expr~1handlebars',
    ]);
  });
});
