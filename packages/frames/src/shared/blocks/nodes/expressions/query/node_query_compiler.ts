import type { Observable } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { StructuredNodeQueryNode, nodeQueryRun, type NodeQueryStep } from './node_query.ts';
import { QueryPipeline } from './query_pipeline.ts';

type NodeQueryInput = NodeQueryStep | [Expression, NodeQueryStep];

/**
 * Executes `@expr/node_query`. The input is a node, or a run of a node
 * (`{ query, tables, options, arguments }`), which passes the values of the
 * run beside the node. The operator form, `[source, step]`, binds the source
 * as the query's driving relation.
 */
class NodeQueryExpression extends ExpressionInstance<NodeQueryInput, Table> {
  readonly output$: Observable<Table>;
  private readonly pipeline: QueryPipeline;
  private input: NodeQueryInput | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.pipeline = new QueryPipeline(env);
    this.output$ = this.pipeline.output$;
  }

  next(input: NodeQueryInput): void {
    if (input === this.input) {
      return;
    }
    const [source, step] = Array.isArray(input) ? input : [null, input];
    const run = nodeQueryRun(step);
    if (!(run.query instanceof StructuredNodeQueryNode)) {
      throw new TypeError('@expr/node_query requires a StructuredNodeQueryNode.');
    }
    this.pipeline.set(run.query, run.query.runWalk(run, source));
    this.input = input;
  }

  dispose(): void {
    this.pipeline.dispose();
  }
}

export default NodeQueryExpression;
