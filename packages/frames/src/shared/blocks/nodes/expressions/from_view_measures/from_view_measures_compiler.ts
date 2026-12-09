import { distinctUntilChanged, map } from 'rxjs';
import type { CatalogClausesInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { deferSource } from '../../../runtime/expressions/expression_source.ts';
import { ListedTableExpression } from '../catalog/listed_table_expression.ts';
import { measuresTable } from './measures_table.ts';

/**
 * Lists measures from the current frame runtime's view, including measures
 * from imported tables. Optional `where`, `order_by`, and `limit` clauses
 * apply to the listed rows. The output emits nothing until a frame runtime is
 * available in the context.
 */
class FromViewMeasuresExpression extends ListedTableExpression<CatalogClausesInput> {
  constructor(env: ExpressionEnvironment) {
    super(env, '@expr/from_view_measures');
    this.table.next(
      deferSource(() =>
        env.context.value$(FrameRuntimeContext).pipe(
          distinctUntilChanged(
            (a, b) =>
              a.frame.view.lowered === b.frame.view.lowered &&
              a.engine.queryDialect === b.engine.queryDialect,
          ),
          map((runtime) => measuresTable(runtime.frame.view.lowered, runtime.engine.queryDialect)),
        ),
      ),
    );
  }
}

export default FromViewMeasuresExpression;
