import type { Observable } from 'rxjs';
import type { CatalogFilterInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import type { Table } from '@noemata/table/table.ts';
import type { CatalogFileRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { CatalogKind, CatalogListOptions } from '../../../../catalog/catalog_kind.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { useFrameResolver } from '../../../runtime/db_runtime_context.ts';
import { getCurrentHooks } from '../../../runtime/hooks/hooks_context.ts';
import { scopeExpressionEnvironment } from '../../../runtime/hooks/scope_expression_environment.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { catalogTable$ } from './catalog_table_source.ts';

/**
 * Returns the catalog table of `kind` for the files `filter` selects, as
 * {@link catalogTable$} emits it. `owner` compares against the route that owns
 * `runtime`. Each listing uses the calling scope's task mode, `extend` entry,
 * and workflow signal.
 */
export function useCatalogTable$<TRow extends CatalogFileRow>(
  kind: CatalogKind<TRow>,
  filter: CatalogFilterInput,
  runtime: FrameRuntime,
  options: CatalogListOptions,
): Observable<Table> {
  const { catalogs } = useFrameResolver();
  const env = scopeExpressionEnvironment(getCurrentHooks());
  const owner = runtime.frame.route?.hostFrameId ?? null;
  const { plan } = options;
  return useMemo(
    () => catalogTable$(kind, catalogs, filter, owner, { plan }, env),
    [kind, catalogs, filter, owner, plan, env],
  );
}
