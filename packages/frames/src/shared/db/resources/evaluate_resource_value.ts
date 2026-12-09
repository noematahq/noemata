import { BehaviorSubject } from 'rxjs';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { RESOURCE_EXPRESSION_IDS } from '@noemata/frames-schema/db/resources/resource_expression.ts';
import { createExpressionRegistry } from '../../blocks/registry/create_expression_registry.ts';
import { Context } from '../../blocks/runtime/context/context.ts';
import { compilingNodeContext } from '../../blocks/runtime/expressions/compiling_node_context.ts';
import { evaluateExpression } from '../../blocks/runtime/expressions/evaluate_expression.ts';
import type { ExpressionInstanceClass } from '../../blocks/runtime/expressions/expression_instance.ts';
import { DeploymentSettingsContext } from '../../blocks/runtime/db_runtime_context.ts';
import { ExpressionRegistryContext } from '../../blocks/runtime/expression_registry_context.ts';
import type { Registry } from '../../blocks/runtime/registry.ts';
import { RegistryTypeNotRegisteredError } from '../../blocks/runtime/registry_errors.ts';
import {
  createTemplateRegistry,
  TemplateRegistryContext,
  type ContextDocument,
  type TemplateRootDocument,
} from '../../templates/template_registry.ts';
import { UnsupportedResourceExpressionError } from './resource_expression_errors.ts';

/** Parameters and template files available to a resource expression. */
export interface ResourceEvaluationScope {
  /** Template parameters, set as context values by name. */
  params: Readonly<Record<string, unknown>>;
  /** File declaring the expression; local template refs resolve against its `templates`. */
  document: TemplateRootDocument;
  /** Other template files that `@expr/use` refs resolve against. */
  templates: readonly ContextDocument[];
  /**
   * The deployment settings `@expr/from_settings` reads, or `null` when the
   * store's files have no settings file.
   */
  settings: DeploymentSettings | null;
}

/** Expressions used by the evaluator, including `@expr/context` expanded by `@expr/use`. */
const EVALUATOR_EXPRESSION_IDS: ReadonlySet<string> = new Set([
  ...RESOURCE_EXPRESSION_IDS,
  '@expr/resolve',
  '@expr/context',
]);

let registry: Promise<Registry<ExpressionInstanceClass>> | null = null;

/** Loads the instance class of each expression accepted by the evaluator. */
function evaluatorRegistry(): Promise<Registry<ExpressionInstanceClass>> {
  registry ??= (async () => {
    const created = createExpressionRegistry(EVALUATOR_EXPRESSION_IDS);
    await Promise.all([...EVALUATOR_EXPRESSION_IDS].map((type) => created.get(type)));
    return created;
  })();
  return registry;
}

/**
 * Resolves the resource expressions in `value` using `scope`. A caller
 * evaluates only a value that holds an expression; a resource definition
 * node records that in `holdsExpression`. Throws
 * {@link UnsupportedResourceExpressionError} for unsupported expressions,
 * including expressions inside a used expression template.
 */
export async function evaluateResourceValue(
  value: unknown,
  scope: ResourceEvaluationScope,
): Promise<unknown> {
  const expressions = await evaluatorRegistry();
  const context = new Context();
  context.set(ExpressionRegistryContext, new BehaviorSubject(expressions));
  context.set(
    TemplateRegistryContext,
    new BehaviorSubject(createTemplateRegistry(scope.document, scope.templates)),
  );
  context.set(DeploymentSettingsContext, new BehaviorSubject(scope.settings));
  for (const [name, param] of Object.entries(scope.params)) {
    context.set(name, new BehaviorSubject(param));
  }
  try {
    const evaluation = await evaluateExpression({
      context,
      registry: expressions,
      telemetry: RESOURCE_NODE,
      expression: expr('@expr/resolve', value as Expression),
      // A resources-file load is cached and shared by every reader of the
      // file, so no caller's lifetime ends it.
      signal: null,
      // Resource expressions start no executions.
      waitForIdle: false,
    });
    if ('value' in evaluation) {
      return evaluation.value;
    }
    const unregistered = unregisteredType(evaluation.error);
    if (unregistered !== null) {
      throw new UnsupportedResourceExpressionError(unregistered, { cause: evaluation.error });
    }
    throw evaluation.error;
  } finally {
    context.dispose();
  }
}

/** The telemetry node of resource expressions. */
const RESOURCE_NODE = compilingNodeContext('resource');

/** Returns the unregistered expression type in an error's cause chain. */
function unregisteredType(error: unknown): string | null {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (RegistryTypeNotRegisteredError.is(current)) {
      return current.type;
    }
  }
  return null;
}
