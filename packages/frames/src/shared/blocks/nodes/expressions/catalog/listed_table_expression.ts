import type { Observable } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import type { CatalogClausesInput } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import { ScopeOverlay } from '../../../runtime/context/scope_overlay.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import type { SourceInput } from '../../../runtime/expressions/expression_source.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { AuthoredQueryRun } from '../query/authored_query_run.ts';
import {
  CATALOG_TABLE,
  hasCatalogClauses,
  type ListedTableExpressionType,
} from './catalog_query.ts';

/**
 * Exposes a listed table, applying `where`, `order_by`, and `limit` through an
 * unbound query when any clause is present. The query ignores the page time
 * range and ambient filters. Subclasses provide the listing through {@link table}.
 */
export abstract class ListedTableExpression<
  TInput extends CatalogClausesInput,
> extends ExpressionInstance<TInput, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  /** The listed table; the query reads it as {@link CATALOG_TABLE}. */
  protected readonly table = new SwitchedOutput<Table>(this.env.owner);
  private readonly type: ListedTableExpressionType;
  /** The query over the listed table, created when an input includes a clause. */
  private run: AuthoredQueryRun<ListedTableExpressionType> | null = null;
  /** The most recent input, or `null` before the first input. */
  protected input: TInput | null = null;
  private queried: boolean | null = null;

  constructor(env: ExpressionEnvironment, type: ListedTableExpressionType) {
    super(env);
    this.type = type;
  }

  next(input: TInput): void {
    if (input === this.input) {
      return;
    }
    const queried = hasCatalogClauses(input);
    const run = queried ? (this.run ??= this.createRun()) : null;
    this.list(input);
    run?.set(input);
    if (queried !== this.queried) {
      this.output$.next(this.follow(run?.output$ ?? this.table));
      this.queried = queried;
    }
    this.input = input;
  }

  dispose(): void {
    this.run?.dispose();
    this.table.complete();
    this.output$.complete();
  }

  /** Updates {@link table} for `input`; called before each new input is queried. */
  protected list(_input: TInput): void {}

  /** The output that follows `result$`, the listed table or the query over it. */
  protected follow(result$: Observable<Table>): SourceInput<Table> {
    return result$;
  }

  private createRun(): AuthoredQueryRun<ListedTableExpressionType> {
    const overlay = new ScopeOverlay(this.env.context, new Map([[CATALOG_TABLE, this.table]]));
    return new AuthoredQueryRun(this.env.withContext(overlay), this.type);
  }
}
