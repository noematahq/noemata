import {
  combineLatest,
  defer,
  distinctUntilChanged,
  identity,
  map,
  Observable,
  of,
  startWith,
  switchMap,
  throwError,
} from 'rxjs';
import { sameJsonValue } from '@noemata/std/same_json_value.ts';
import type { CatalogFilterInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import type { Table } from '@noemata/table/table.ts';
import type { CatalogFileRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { CatalogFilter } from '../../../../catalog/catalog_filter.ts';
import {
  catalogTable,
  type CatalogKind,
  type CatalogListOptions,
} from '../../../../catalog/catalog_kind.ts';
import type { WorkspaceCatalogs } from '../../../../catalog/workspace_catalogs.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { runAbortable } from '../../../util/run_abortable.ts';
import {
  consumerNodeContext,
  executionTracking$,
  trackExecution,
} from '../query/track_execution.ts';
import { CatalogUnavailableError } from './catalog_errors.ts';

/**
 * Emits a table for the files selected by `filter` and updates it when
 * workspace changes alter the rows. Listing errors appear in the `Error`
 * column. Throws when the host supplies no catalogs. An `owner` filter without
 * an `ownerFrameId` produces an empty table.
 *
 * Each listing is tracked with the task mode, `extend` entry, and workflow
 * signal from `env.context`.
 */
export function catalogTable$<TRow extends CatalogFileRow>(
  kind: CatalogKind<TRow>,
  catalogs: WorkspaceCatalogs | undefined,
  filter: CatalogFilterInput,
  ownerFrameId: string | null,
  options: CatalogListOptions,
  env: ExpressionEnvironment,
): Observable<Table> {
  if (catalogs === undefined) {
    return throwError(() => new CatalogUnavailableError(kind.expression));
  }
  if (filter.owner !== undefined && ownerFrameId === null) {
    return of(catalogTable(kind, []));
  }
  const selection: CatalogFilter = {
    paths: filter.paths ?? null,
    owner:
      filter.owner === undefined || ownerFrameId === null
        ? null
        : { frameId: ownerFrameId, scope: filter.owner },
  };
  const changes$ = new Observable<void>((subscriber) =>
    catalogs.subscribe(() => subscriber.next()),
  ).pipe(startWith(undefined));
  // Only the streams of these stages are read, so they hold nothing to dispose.
  const tracking$ = executionTracking$(env.context, new Stages(env));
  return defer(() => {
    const node = consumerNodeContext(env.telemetry);
    return combineLatest([tracking$, changes$]).pipe(
      switchMap(([tracking]) =>
        trackExecution(
          env.executions,
          runAbortable((signal) => kind.list(catalogs, selection, signal, options)),
          { tracking, node, project: identity },
        ),
      ),
    );
  }).pipe(
    // Edits to unrelated files list the same rows again; keep the previous table.
    distinctUntilChanged<TRow[]>(sameJsonValue),
    map((rows) => catalogTable(kind, rows)),
    abortableShareReplay(),
  );
}
