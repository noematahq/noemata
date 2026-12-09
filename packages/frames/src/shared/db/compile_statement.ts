import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { CompileReads } from './compile_reads.ts';
import { NO_COMPILE_RESOURCES } from './compile_resources.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { inlineStatement } from './inline_statement.ts';
import { InstanceStatement, statementQuery, type StatementInput } from './instance_statement.ts';
import type { ViewCompileOptions } from './view_compile_options.ts';
import type { ViewCompiledQuery, ViewCompiler } from './view_compiler.ts';

/**
 * A statement's query compiled against its view instance under one root
 * context and set of compile options: what `DBEngine.plan` renders and binds,
 * or what `DBEngine.prepare` keeps. It lives for the call that plans it; no
 * prepared statement keeps it.
 */
export interface CompiledStatement extends ViewCompiledQuery {
  /**
   * What the compile of an instance statement read, which a prepared
   * statement keeps in its shape (`ViewCompiler.compileInstance`); `null` for
   * the compile of a query node, an inline statement, and a compile that a
   * later compile cannot make again from its reads.
   */
  readonly reads: CompileReads | null;
}

/**
 * A compile of a statement, whether it compiled the query or returned the
 * query's parsed form, and what it read (`CompiledStatement.reads`).
 */
export interface StatementCompile {
  readonly compiled: ViewCompiledQuery;
  readonly outcome: 'inline' | 'compiled';
  readonly reads: CompileReads | null;
}

/** The compiled statement of `compiled`, which read `reads`. */
export function compiledStatement(
  compiled: ViewCompiledQuery,
  reads: CompileReads | null,
): CompiledStatement {
  return {
    node: compiled.node,
    parameters: compiled.parameters,
    interning: compiled.interning,
    resources: compiled.resources,
    reads,
  };
}

/**
 * Compiles the query of `statement` against `instance` with `compiler`. A
 * query that reads only inline tables compiles to its parsed form
 * ({@link inlineStatement}), with the values of the statement's own
 * parameters (`DBQueryContext.values`), the route's values and the deployment
 * and cluster names as its parameters. An instance
 * statement compiles with what the compile read
 * (`ViewCompiler.compileInstance`), and every other query compiles as it is.
 */
export function compileStatement(
  compiler: ViewCompiler,
  instance: ViewInstanceNode,
  statement: StatementInput,
  context: DBQueryContext,
  options: ViewCompileOptions,
): StatementCompile {
  const inline = inlineStatement(
    statementQuery(statement),
    options.relations,
    instance.lowered,
    compiler.dialect,
  );
  if (inline !== null) {
    const parameters = compiler.parameters(instance);
    return {
      compiled: {
        node: inline,
        parameters:
          context.values === undefined ? parameters : { ...context.values, ...parameters },
        interning: instance.lowered.cached.layer,
        resources: NO_COMPILE_RESOURCES,
      },
      outcome: 'inline',
      reads: null,
    };
  }
  if (statement instanceof InstanceStatement) {
    const { compiled, reads } = compiler.compileInstance(instance, statement, context, options);
    return { compiled, outcome: 'compiled', reads };
  }
  return {
    compiled: QueryInvocationNode.is(statement)
      ? compiler.compileInvocation(instance, statement, context, options)
      : compiler.compile(instance, statement, context, options),
    outcome: 'compiled',
    reads: null,
  };
}
