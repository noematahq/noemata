import { expect, it, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { q } from '@noemata/sql/query_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { Table } from '@noemata/table/table.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import {
  CallingThreadInMemoryEngine,
  type InMemoryEngine,
} from '@noemata/frames/shared/db/in_memory_engine.ts';
import { createInlineExecutor } from '@noemata/frames/shared/db/in_memory_executor.ts';
import { emptyViewInstance } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { NO_RESOURCE_LEDGER } from '../shared/db/resources/resource_ledger_store.ts';
import { createBrowserDBChannel } from './browser_channel.ts';
import { createBrowserDBEngine } from './create_browser_db_engine.ts';

const EMPTY_VIEW = emptyViewInstance(TEST_NODE_HOST);

it('uses the injected runtime for browser in-memory SQL without sending a remote query', async () => {
  const deployment = {
    clickhouse: { database: 'noemata', readonly: 1 as const, cluster: 'default' },
  };
  const channel = createBrowserDBChannel(deployment, 'https://noemata.example', (input, init) =>
    fetch(input, init),
  );
  // An engine that plans and runs the statement on this thread and answers as a worker does.
  const inline = new CallingThreadInMemoryEngine<unknown>({
    dialect: CLICKHOUSE_STATEMENT_AST,
    rules: { clickhouse: CLICKHOUSE_IN_MEMORY_RULES },
  });
  const execute = vi.fn<InMemoryEngine<unknown>['execute']>((statement, tables, options) => {
    const execution = inline.execute(statement, tables, options);
    return { mode: 'worker', run: async () => execution.run() };
  });
  const remote = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected remote query'));
  const engine = createBrowserDBEngine(
    channel,
    deployment,
    new ServerLoggerProvider().get(),
    NO_RESOURCE_LEDGER,
    {
      executor: createInlineExecutor(),
      engine: {
        execute,
        render: (statement, options) => inline.render(statement, options),
      },
    },
  );
  try {
    const result = await firstValueFrom(
      engine.execute(
        engine.plan(
          engine.compileStatement(
            await engine.discover(EMPTY_VIEW),
            q.uncached.syntax.statement('SELECT id FROM ext WHERE id > 1'),
          ),
          { closed: true },
        ),
        {
          kind: 'panel',
          tables: new Map([['ext', Table.fromArrays({ id: [1, 2, 3] })]]),
        },
      ),
    );
    expect(result.toRecords()).toEqual([{ id: 2 }, { id: 3 }]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(remote).not.toHaveBeenCalled();
    expect(execute.mock.calls[0]![2].signal).toBeDefined();
  } finally {
    await channel.close();
    remote.mockRestore();
  }
});
