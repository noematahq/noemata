import { distinctUntilChanged, map } from 'rxjs';
import type { CatalogClausesInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { deferSource } from '../../../runtime/expressions/expression_source.ts';
import { ListedTableExpression } from '../catalog/listed_table_expression.ts';
import { viewTablesTable } from './view_tables_table.ts';

/**
 * Lists the tables in the current frame's view, including imported
 * tables. Optional `where`, `order_by`, and `limit` clauses apply to the
 * listed rows. The output emits nothing until a frame runtime is available in
 * the context.
 */
class FromViewTablesExpression extends ListedTableExpression<CatalogClausesInput> {
  constructor(env: ExpressionEnvironment) {
    super(env, '@expr/from_view_tables');
    this.table.next(
      deferSource(() =>
        env.context.value$(FrameRuntimeContext).pipe(
          distinctUntilChanged((a, b) => a.frame.view.lowered === b.frame.view.lowered),
          map((runtime) => viewTablesTable(runtime.frame.view.lowered)),
        ),
      ),
    );
  }
}

export default FromViewTablesExpression;
