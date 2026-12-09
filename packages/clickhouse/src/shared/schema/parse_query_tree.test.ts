import { describe, expect, it } from 'vitest';
import { parseQueryTree, collectFunctionNames, extractWithAliases } from './parse_query_tree.ts';

// ---------------------------------------------------------------------------
// Captured EXPLAIN QUERY TREE run_passes=0 output
// ---------------------------------------------------------------------------

const WITH_ALIASES_OUTPUT = `QUERY id: 0
  WITH
    LIST id: 1, nodes: 6
      FUNCTION id: 2, alias: DurationMs, function_name: divide, function_type: ordinary
        ARGUMENTS
          LIST id: 3, nodes: 2
            IDENTIFIER id: 4, identifier: Duration
            CONSTANT id: 5, constant_value: Float64_1000000, constant_value_type: Float64
      FUNCTION id: 6, alias: DurationAvg, function_name: avg, function_type: ordinary
        ARGUMENTS
          LIST id: 7, nodes: 1
            IDENTIFIER id: 8, identifier: DurationMs
      FUNCTION id: 9, alias: ErrorCount, function_name: countIf, function_type: ordinary
        ARGUMENTS
          LIST id: 10, nodes: 1
            IDENTIFIER id: 11, identifier: IsError
      FUNCTION id: 12, alias: ErrorRate, function_name: divide, function_type: ordinary
        ARGUMENTS
          LIST id: 13, nodes: 2
            IDENTIFIER id: 14, identifier: ErrorCount
            FUNCTION id: 15, function_name: count, function_type: ordinary
      FUNCTION id: 16, alias: IsError, function_name: equals, function_type: ordinary
        ARGUMENTS
          LIST id: 17, nodes: 2
            FUNCTION id: 18, function_name: lower, function_type: ordinary
              ARGUMENTS
                LIST id: 19, nodes: 1
                  IDENTIFIER id: 20, identifier: StatusCode
            CONSTANT id: 21, constant_value: 'error', constant_value_type: String
      FUNCTION id: 22, alias: IsIncomingRequest, function_name: equals, function_type: ordinary
        ARGUMENTS
          LIST id: 23, nodes: 2
            IDENTIFIER id: 24, identifier: SpanKind
            CONSTANT id: 25, constant_value: 'Server', constant_value_type: String
  PROJECTION
    LIST id: 26, nodes: 1
      MATCHER id: 27, matcher_type: ASTERISK
  JOIN TREE
    IDENTIFIER id: 28, identifier: otel.otel_traces`;

const RESOLVED_QUERY_TREE = `QUERY id: 0
  PROJECTION COLUMNS
    ErrorCount UInt64
    DurationAvg Float64
  PROJECTION
    LIST id: 1, nodes: 2
      FUNCTION id: 2, function_name: countIf, function_type: aggregate, result_type: UInt64
        ARGUMENTS
          LIST id: 3, nodes: 1
            FUNCTION id: 4, function_name: equals, function_type: ordinary, result_type: LowCardinality(UInt8)
              ARGUMENTS
                LIST id: 5, nodes: 2
                  FUNCTION id: 6, function_name: lower, function_type: ordinary, result_type: LowCardinality(String)
                    ARGUMENTS
                      LIST id: 7, nodes: 1
                        COLUMN id: 8, column_name: StatusCode, result_type: LowCardinality(String), source_id: 9
                  CONSTANT id: 10, constant_value: 'error', constant_value_type: String
      FUNCTION id: 11, function_name: divide, function_type: ordinary, result_type: Float64
        ARGUMENTS
          LIST id: 12, nodes: 2
            FUNCTION id: 13, function_name: avg, function_type: aggregate, result_type: Float64
              ARGUMENTS
                LIST id: 14, nodes: 1
                  COLUMN id: 15, column_name: Duration, result_type: UInt64, source_id: 9
            CONSTANT id: 16, constant_value: Float64_1000000, constant_value_type: Float64
  JOIN TREE
    TABLE id: 9, alias: __table1, table_name: otel.otel_traces`;

// ---------------------------------------------------------------------------
// Simpler output for basic parsing tests
// ---------------------------------------------------------------------------

const SIMPLE_QUERY = `QUERY id: 0
  PROJECTION
    LIST id: 1, nodes: 1
      COLUMN id: 2, column_name: id, result_type: UInt64, source_id: 3
  JOIN TREE
    TABLE id: 3, table_name: default.test`;

describe('parseQueryTree', () => {
  it('parses simple query tree', () => {
    const root = parseQueryTree(SIMPLE_QUERY);

    expect(root.type).toBe('QUERY');
    expect(root.properties.get('id')).toBe('0');

    // PROJECTION section
    const projection = root.children.get('PROJECTION');
    expect(projection).toBeDefined();
    expect(projection!.length).toBe(1);
    expect(projection![0].type).toBe('LIST');

    // LIST contains COLUMN
    const columns = projection![0].children.get('');
    expect(columns).toBeDefined();
    expect(columns!.length).toBe(1);
    expect(columns![0].type).toBe('COLUMN');
    expect(columns![0].properties.get('column_name')).toBe('id');
    expect(columns![0].properties.get('result_type')).toBe('UInt64');

    // JOIN TREE section
    const joinTree = root.children.get('JOIN TREE');
    expect(joinTree).toBeDefined();
    expect(joinTree!.length).toBe(1);
    expect(joinTree![0].type).toBe('TABLE');
    expect(joinTree![0].properties.get('table_name')).toBe('default.test');
  });

  it('parses WITH clause aliases', () => {
    const root = parseQueryTree(WITH_ALIASES_OUTPUT);

    expect(root.type).toBe('QUERY');

    const withSection = root.children.get('WITH');
    expect(withSection).toBeDefined();
    expect(withSection!.length).toBe(1); // one LIST node

    const list = withSection![0];
    expect(list.type).toBe('LIST');
    expect(list.properties.get('nodes')).toBe('6');

    // Direct children of the LIST are the CSE function nodes
    const cses = list.children.get('') ?? [];
    expect(cses.length).toBe(6);

    // Check the first CSE: DurationMs = divide(Duration, 1e6)
    const durationMs = cses[0];
    expect(durationMs.type).toBe('FUNCTION');
    expect(durationMs.properties.get('alias')).toBe('DurationMs');
    expect(durationMs.properties.get('function_name')).toBe('divide');

    // DurationMs has ARGUMENTS section
    const args = durationMs.children.get('ARGUMENTS');
    expect(args).toBeDefined();
    expect(args!.length).toBe(1);
    expect(args![0].type).toBe('LIST');

    // LIST contains IDENTIFIER and CONSTANT
    const argNodes = args![0].children.get('') ?? [];
    expect(argNodes.length).toBe(2);
    expect(argNodes[0].type).toBe('IDENTIFIER');
    expect(argNodes[0].properties.get('identifier')).toBe('Duration');
    expect(argNodes[1].type).toBe('CONSTANT');
  });

  it('parses resolved query tree with function types', () => {
    const root = parseQueryTree(RESOLVED_QUERY_TREE);

    const projection = root.children.get('PROJECTION')!;
    const list = projection[0];
    const fns = list.children.get('') ?? [];

    expect(fns.length).toBe(2);

    // countIf is aggregate
    expect(fns[0].properties.get('function_name')).toBe('countIf');
    expect(fns[0].properties.get('function_type')).toBe('aggregate');

    // divide is ordinary (wraps avg which is aggregate)
    expect(fns[1].properties.get('function_name')).toBe('divide');
    expect(fns[1].properties.get('function_type')).toBe('ordinary');
  });
});

describe('collectFunctionNames', () => {
  it('finds all function names in a subtree', () => {
    const root = parseQueryTree(WITH_ALIASES_OUTPUT);
    const aliases = extractWithAliases(root);

    // IsError = equals(lower(StatusCode), 'error')
    const isError = aliases.get('IsError')!;
    const names = collectFunctionNames(isError);
    expect(names).toEqual(new Set(['equals', 'lower']));

    // ErrorRate = divide(ErrorCount, count())
    const errorRate = aliases.get('ErrorRate')!;
    const rateNames = collectFunctionNames(errorRate);
    expect(rateNames).toEqual(new Set(['divide', 'count']));
  });
});

describe('extractWithAliases', () => {
  it('extracts all CSE aliases', () => {
    const root = parseQueryTree(WITH_ALIASES_OUTPUT);
    const aliases = extractWithAliases(root);

    expect([...aliases.keys()].sort()).toEqual([
      'DurationAvg',
      'DurationMs',
      'ErrorCount',
      'ErrorRate',
      'IsError',
      'IsIncomingRequest',
    ]);
  });

  it('returns empty map for query without WITH', () => {
    const root = parseQueryTree(SIMPLE_QUERY);
    const aliases = extractWithAliases(root);
    expect(aliases.size).toBe(0);
  });
});
