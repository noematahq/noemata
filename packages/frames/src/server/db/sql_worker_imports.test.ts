import { MessageChannel, Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { afterEach, expect, it } from 'vitest';
import { SharedRecordRing } from '@noemata/workers/shared_record_ring.ts';

/**
 * Modules that a SQL worker task never runs. Each pattern matches a part of
 * a loaded module's URL.
 */
const EXCLUDED = [
  // Telemetry SDK and API.
  '/packages/telemetry/',
  '/@opentelemetry/',
  'rxjs',
  // Query nodes.
  '/packages/sql/src/shared/query_node_base.ts',
  // The worker reads the fragments of the calling thread and writes none.
  '/packages/sql/src/shared/ast/ast_writer.ts',
  '/packages/sql/src/shared/ast/ast_region_sender.ts',
  // Database clients and dialects. The lexer, the parser, the encoder of object trees and the function catalog are among them.
  '/packages/clickhouse/',
  '/packages/clickhouse-sql/',
  // Authored-schema validation.
  '/packages/tinyschema/',
  '@cfworker',
];

/** The ClickHouse modules the worker types plans with: the type rules and the modules they import. */
const CLICKHOUSE_RULES = [
  '/packages/clickhouse-sql/src/shared/in_memory_rules.ts',
  '/packages/clickhouse-sql/src/shared/in_memory_arith.ts',
  '/packages/clickhouse-sql/src/shared/in_memory_json.ts',
];

/**
 * The ClickHouse modules the worker prints statement ASTs with: the tag
 * table, the printer over fragments and the modules it imports. `print.ts`,
 * which encodes an object tree before it prints, is not among them, and
 * neither are the lexer and `placeholders.ts`: a `raw` record holds the
 * placeholders of its text, so the printer does not scan text.
 */
const CLICKHOUSE_PRINTER = [
  '/packages/clickhouse-sql/src/shared/statement_ast_dialect.ts',
  '/packages/clickhouse-sql/artifacts/ast_tags.ts',
  '/packages/clickhouse-sql/src/shared/print_ast.ts',
  '/packages/clickhouse-sql/src/shared/print_ast_errors.ts',
  '/packages/clickhouse-sql/src/shared/ast_parameters.ts',
  '/packages/clickhouse-sql/src/shared/print_marks.ts',
  '/packages/clickhouse-sql/src/shared/lowering_error.ts',
  '/packages/clickhouse-sql/src/shared/operators.ts',
  '/packages/clickhouse-sql/artifacts/operators.ts',
  '/packages/clickhouse-sql/src/shared/text.ts',
];

/**
 * The ClickHouse modules the worker plans statement ASTs with: the reader
 * of ClickHouse records, the engine settings and the modules they import.
 */
const CLICKHOUSE_STATEMENT_READER = [
  '/packages/clickhouse-sql/src/shared/engine/clickhouse_statement_reader.ts',
  '/packages/clickhouse-sql/src/shared/engine/clickhouse_engine_settings.ts',
  '/packages/clickhouse-sql/src/shared/engine/clickhouse_syntax.ts',
  '/packages/clickhouse-sql/src/shared/engine/clickhouse_lowering.ts',
  '/packages/clickhouse-sql/src/shared/engine/clickhouse_macro_shapes.ts',
  '/packages/clickhouse-sql/src/shared/engine/clickhouse_operations.ts',
  '/packages/clickhouse-sql/src/shared/call_reading.ts',
  '/packages/clickhouse-sql/src/shared/aggregate_functions.ts',
  '/packages/clickhouse-sql/artifacts/aggregate_functions.ts',
  '/packages/clickhouse-sql/src/shared/ast_flags.ts',
  '/packages/clickhouse-sql/src/shared/logical_type_names.ts',
  '/packages/clickhouse-sql/src/shared/placeholder_literal_value.ts',
];

/**
 * The modules of `packages/sql` that the worker reads regions and fragments
 * with, and the planner over fragments.
 */
const FRAGMENT_READER = [
  '/packages/sql/src/shared/ast/ast_region.ts',
  '/packages/sql/src/shared/ast/ast_region_holder.ts',
  '/packages/sql/src/shared/ast/ast_reader.ts',
  '/packages/sql/src/shared/ast/statement_ast_codec.ts',
  '/packages/sql/src/shared/engine/ast_cursors.ts',
  '/packages/sql/src/shared/engine/fragment_programs.ts',
  '/packages/sql/src/shared/engine/plan_statement.ts',
];

const ALLOWED = [...CLICKHOUSE_RULES, ...CLICKHOUSE_PRINTER, ...CLICKHOUSE_STATEMENT_READER];

const workers: Worker[] = [];

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
});

it('loads the type rules, the fragment reader, the fragment printer and the planner over fragments, and no telemetry, query node, node planner, fragment writer, lexer, parser, database client, or schema modules', async () => {
  const report = new MessageChannel();
  const payloads = new MessageChannel();
  const results = new MessageChannel();
  const worker = new Worker(new URL('./testing/trace_module_loads.ts', import.meta.url), {
    workerData: {
      entry: new URL('./sql_worker.ts', import.meta.url).href,
      report: report.port2,
      kind: 'sql',
      requests: SharedRecordRing.create(1, 64).buffer,
      completions: SharedRecordRing.create(1, 64).buffer,
      payloads: payloads.port2,
      results: results.port1,
      resources: null,
    },
    transferList: [report.port2, payloads.port2, results.port1],
  });
  workers.push(worker);
  const [loaded] = (await once(report.port1, 'message')) as [string[]];
  report.port1.close();
  expect(loaded.some((url) => url.endsWith('/shared/db/execute_sql_worker.ts'))).toBe(true);
  expect(
    loaded.filter(
      (url) =>
        EXCLUDED.some((pattern) => url.includes(pattern)) &&
        !ALLOWED.some((path) => url.endsWith(path)),
    ),
  ).toEqual([]);
  expect(
    [...ALLOWED, ...FRAGMENT_READER].filter((path) => !loaded.some((url) => url.endsWith(path))),
  ).toEqual([]);
});
