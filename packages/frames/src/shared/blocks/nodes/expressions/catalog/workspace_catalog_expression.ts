import { Observable } from 'rxjs';
import type {
  CatalogExpressionInput,
  CatalogFilterInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import type { CatalogFileRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { Table } from '@noemata/table/table.ts';
import type { CatalogKind, CatalogListOptions } from '../../../../catalog/catalog_kind.ts';
import type { WorkspaceCatalogs } from '../../../../catalog/workspace_catalogs.ts';
import type { FrameResolver } from '../../../../db/frame_resolver.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameResolverContext, FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { catalogTable$ } from './catalog_table_source.ts';
import { ListedTableExpression } from './listed_table_expression.ts';

const NO_FILTER: CatalogFilterInput = {};

const NO_PLAN: CatalogListOptions = { plan: false };

const PLAN: CatalogListOptions = { plan: true };

/**
 * Lists workspace files of `kind` that match `filter`. When `input.plan` is
 * true, the table includes `Change`. The expression applies `where`,
 * `order_by`, and `limit` as an unbound query over the listed table. It does
 * not apply the page time range or ambient filters. `owner` matches the route
 * of the frame runtime. The output is silent until the context provides a
 * frame resolver and runtime.
 */
export abstract class WorkspaceCatalogExpression<
  TRow extends CatalogFileRow,
> extends ListedTableExpression<CatalogExpressionInput> {
  private readonly kind: CatalogKind<TRow>;
  /** The latest resolver and runtime of the context, or `null` before one was received. */
  private resolver: FrameResolver | null = null;
  private runtime: FrameRuntime | null = null;
  /** What {@link table} lists; `listed` is `false` before the first listing. */
  private listed = false;
  private catalogs: WorkspaceCatalogs | undefined = undefined;
  private owner: string | null = null;
  private filter: CatalogFilterInput = NO_FILTER;
  private plan = false;

  constructor(env: ExpressionEnvironment, kind: CatalogKind<TRow>) {
    super(env, kind.expression);
    this.kind = kind;
  }

  /** Points {@link table} at the listing of `input` for the latest resolver and runtime. */
  protected override list(input: CatalogExpressionInput): void {
    const resolver = this.resolver;
    const runtime = this.runtime;
    if (resolver === null || runtime === null) {
      return;
    }
    const catalogs = resolver.catalogs;
    const owner = runtime.frame.route?.hostFrameId ?? null;
    const filter = input.filter ?? NO_FILTER;
    const plan = input.plan === true;
    if (
      this.listed &&
      catalogs === this.catalogs &&
      owner === this.owner &&
      filter === this.filter &&
      plan === this.plan
    ) {
      return;
    }
    this.table.next(
      catalogTable$(this.kind, catalogs, filter, owner, plan ? PLAN : NO_PLAN, this.env),
    );
    this.listed = true;
    this.catalogs = catalogs;
    this.owner = owner;
    this.filter = filter;
    this.plan = plan;
  }

  /** An output that follows `result$` and keeps the listing on the context's latest resolver and runtime. */
  protected override follow(result$: Observable<Table>): Observable<Table> {
    return new Observable<Table>((subscriber) => {
      const context = this.env.context;
      const update = (): void => {
        if (this.input !== null) {
          this.list(this.input);
        }
      };
      const resolvers = context.value$(FrameResolverContext).subscribe({
        next: (resolver) => {
          this.resolver = resolver;
          update();
        },
        error: (error: unknown) => subscriber.error(error),
      });
      const runtimes = context.value$(FrameRuntimeContext).subscribe({
        next: (runtime) => {
          this.runtime = runtime;
          update();
        },
        error: (error: unknown) => subscriber.error(error),
      });
      const result = subscriber.closed ? null : result$.subscribe(subscriber);
      return () => {
        resolvers.unsubscribe();
        runtimes.unsubscribe();
        result?.unsubscribe();
      };
    });
  }
}
