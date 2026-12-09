import {
  BehaviorSubject,
  catchError,
  combineLatest,
  defer,
  filter,
  from,
  map,
  of,
  startWith,
  switchMap,
  throwError,
  type Observable,
} from 'rxjs';
import { isPromise } from '@noemata/std/is_promise.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { type Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type {
  TemplateUseInput,
  TemplateUseReference,
} from '@noemata/frames-schema/templates/use_template_input_schema.ts';
import { TEMPLATE_KINDS } from '@noemata/frames-schema/templates/template_kinds.ts';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { withOverlayPaths } from '@noemata/frames-store/file_kinds.ts';
import { applyOperator } from '../blocks/nodes/expressions/apply_operator.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import { slotBinding$ } from '../blocks/util/slot_binding.ts';
import { ContextKeyNotFoundError } from '../blocks/runtime/context/context_errors.ts';
import type { ReadableContext } from '../blocks/runtime/context/readable_context.ts';
import type { ExpressionEnvironment } from '../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionSlot } from '../blocks/runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { useReadableContext } from '../blocks/runtime/hooks/use_readable_context.ts';
import { useCompiler } from '../blocks/runtime/hooks/use_compiler.ts';
import { BlockSuspendSignal } from '../blocks/runtime/engine_errors.ts';
import { useAsyncValue } from '../blocks/runtime/hooks/use_async_value.ts';
import { useMemo } from '../blocks/runtime/hooks/use_memo.ts';
import type { FrameResolver, TemplateFilesResolution } from '../db/frame_resolver.ts';
import {
  describeRootFrame,
  FrameResolverContext,
  RootFrameContext,
  type RootFrame,
} from '../blocks/runtime/db_runtime_context.ts';
import { LocalDependencyError } from '../store/local_dependency_errors.ts';
import { optionalContextValue$ } from '../blocks/runtime/context/optional_context_value.ts';
import { useOptionalContext } from '../blocks/runtime/hooks/use_context.ts';
import { useObservable } from '../blocks/runtime/hooks/use_observable.ts';
import { RegistryTypeNotRegisteredError } from '../blocks/runtime/registry_errors.ts';
import { WorkflowRunContext } from '../workflows/runtime/run_context.ts';
import { useTemplateRegistry } from './use_template_registry.ts';
import { resolveTemplateParameters } from './resolve_template_parameters.ts';
import { TemplateParameterError } from './template_parameter_error.ts';
import { invocable } from './invocable.ts';
import { LazyTemplateInWorkflowRunError, TemplateNotLoadedError } from './lazy_template_errors.ts';
import {
  extendTemplateRegistry,
  TEMPLATE_REGISTRY_KEY,
  TemplateRegistry,
  TemplateRegistryContext,
  type ContextDocument,
} from './template_registry.ts';
import { normalizeTemplateRef } from './template_ref.ts';
import { templateRefFile } from './walk_use_refs.ts';

/** A template the registry holds for a reference. */
type TemplateValue = Awaited<ReturnType<TemplateRegistry['get']>>;

type TypeOfKind<T extends 'block' | 'expression'> = T extends 'block' ? Block : Expression;

/** The node a template use renders for one set of parameter values. */
interface TemplateUseNode<U> {
  kind: 'block' | 'expression';
  template: TemplateValue;
  /** The template's node, checked by {@link invokedTemplateBody}. */
  body: U;
  /** The parameter names, in the order of `values`. */
  names: readonly string[];
  values: readonly unknown[];
  /** The compiled source of each parameter. */
  sources: Readonly<Record<string, Observable<unknown>>>;
  /** The registry the template's body resolves its own template uses in. */
  bodyRegistry: TemplateRegistry;
  /** The registry of the use site. */
  contextRegistry: TemplateRegistry;
  from: Expression | undefined;
}

/**
 * Creates the hook for regular and lazy block or expression template uses. A
 * lazy use loads a missing template file through the frame resolver and adds
 * its templates to the registry used to render the template.
 */
export function createUseTemplate<
  T extends 'block' | 'expression',
  U extends TypeOfKind<T> = TypeOfKind<T>,
>(kind: T, { lazy }: { lazy: boolean }): UseTemplate<U> {
  return (input: TemplateUseInput, caller?: ReadableContext, from?: Expression): Observable<U> => {
    const ambient = useReadableContext();
    const context = caller ?? ambient;
    const contextRegistry = useTemplateRegistry(context);
    const reference = templateUseReference(input, kind);
    const params = typeof input === 'string' ? undefined : input.params;

    // `lazy` is fixed per factory, so a node calls the same hooks on every render.
    const loadedRegistry = lazy
      ? useLazyTemplateRegistry(reference, contextRegistry, context)
      : null;
    const registry = loadedRegistry ?? contextRegistry;
    const template = getTemplate(registry, reference, loadedRegistry === null ? lazy : null);

    if (isPromise(template)) {
      throw new BlockSuspendSignal(template);
    }

    const bodyRegistry = registry.forFile(templateRefFile(reference) ?? registry.fileId);
    const paramEntries = useMemo(() => Object.entries(params ?? {}), [params]);
    const sources = useMemo(() => {
      const compile = useCompiler();
      return Object.fromEntries(
        paramEntries.map(([name, value]) => [
          name,
          compile(`param:${name}`, asExpression(value), context),
        ]),
      );
    }, [paramEntries, context]);
    const names = useMemo(() => paramEntries.map(([name]) => name), [paramEntries]);
    const values$ = useMemo(() => parameterValues$(names, sources), [sources, names]);
    const body = useMemo(
      () => invokedTemplateBody<U>(kind, template, reference, from),
      [template, from === undefined, reference],
    );
    return useMemo(
      () =>
        values$.pipe(
          map(
            (values) =>
              templateUseNode({
                kind,
                template,
                body,
                names,
                values,
                sources,
                bodyRegistry,
                contextRegistry,
                from,
              }) as U,
          ),
          abortableShareReplay(),
        ),
      [values$, names, sources, template, from, body, bodyRegistry, contextRegistry],
    );
  };
}

/**
 * Expression template uses for an expression instance: the hook-free
 * counterpart of {@link createUseTemplate}. {@link node$} emits the node the
 * use renders; it waits while the template registry, a lazy template file, or
 * a parameter has no value, and fails with the errors the hook throws.
 *
 * Each parameter keeps its instance in its own slot. A changed input rebuilds
 * the node stream, and the stream follows a replaced template registry and a
 * changed lazy template file.
 */
export class ExpressionTemplateUse {
  readonly node$: SwitchedOutput<Expression>;
  private readonly env: ExpressionEnvironment;
  private readonly lazy: boolean;
  private readonly contextRegistry$: Observable<TemplateRegistry>;
  /** The slot of each parameter; null-prototype, so any authored name is safe. */
  private params: Record<string, ExpressionSlot<unknown>> = Object.create(null);
  private reference: string | null = null;
  private from: Expression | undefined = undefined;
  private paramsInput: TemplateUseReference['params'] = undefined;
  private names: readonly string[] = [];
  private sources: Readonly<Record<string, Observable<unknown>>> = {};
  private values$: Observable<unknown[]> = of([]);
  /** The scope value {@link contextRegistry$} last converted, and its registry. */
  private registryScope: unknown = undefined;
  private registry: TemplateRegistry | null = null;
  /** The template file load stream of {@link loadsFor}, by resolver and file. */
  private loads: {
    resolver: FrameResolver | undefined;
    fileId: string | null;
    loads$: Observable<LoadOutcome>;
  } | null = null;
  /** The registry {@link extendedRegistry} last extended, with the documents it added. */
  private extended: {
    registry: TemplateRegistry;
    sources: readonly ContextDocument[];
    extended: TemplateRegistry;
  } | null = null;

  constructor(env: ExpressionEnvironment, { lazy }: { lazy: boolean }) {
    this.env = env;
    this.node$ = new SwitchedOutput<Expression>(env.owner);
    this.lazy = lazy;
    this.contextRegistry$ = optionalContextValue$(TemplateRegistryContext, env.context).pipe(
      map((value) => {
        if (value === undefined) {
          throw new ContextKeyNotFoundError(TemplateRegistryContext, env.context);
        }
        if (value !== this.registryScope || this.registry === null) {
          this.registryScope = value;
          this.registry = TemplateRegistry.from(value);
        }
        return this.registry;
      }),
    );
  }

  /**
   * Renders `input`, applied to `from` when it is an operator.
   *
   * @throws TemplateParameterError when `input` is not an expression template reference.
   * @throws ExpressionError when a parameter expression throws.
   */
  update(input: TemplateUseInput, from: Expression | undefined): void {
    const reference = templateUseReference(input, 'expression');
    const params = typeof input === 'string' ? undefined : input.params;
    const first = this.reference === null;
    if (
      !first &&
      reference === this.reference &&
      params === this.paramsInput &&
      from === this.from
    ) {
      return;
    }
    if (first || params !== this.paramsInput) {
      this.setParams(params);
      this.paramsInput = params;
    }
    this.node$.next(this.nodes$(reference, from));
    this.reference = reference;
    this.from = from;
  }

  dispose(): void {
    for (const name in this.params) {
      this.params[name].dispose();
    }
    this.params = Object.create(null);
    this.node$.complete();
  }

  private setParams(params: TemplateUseReference['params']): void {
    const previous = this.params;
    const slots: Record<string, ExpressionSlot<unknown>> = Object.create(null);
    const sources: Record<string, Observable<unknown>> = {};
    const entries = Object.entries(params ?? {});
    for (const [name, value] of entries) {
      const slot = previous[name] ?? new ExpressionSlot<unknown>(this.env);
      slots[name] = slot;
      slot.set(asExpression(value));
      // A `Subject` keeps its identity so the template can bind through it.
      sources[name] = slotBinding$(slot);
    }
    for (const name in previous) {
      if (!(name in slots)) {
        previous[name].dispose();
      }
    }
    this.params = slots;
    this.names = entries.map(([name]) => name);
    this.sources = sources;
    this.values$ = parameterValues$(this.names, sources);
  }

  /** The nodes `reference` renders for the current parameters. */
  private nodes$(reference: string, source: Expression | undefined): Observable<Expression> {
    const names = this.names;
    const sources = this.sources;
    const values$ = this.values$;
    return this.contextRegistry$.pipe(
      switchMap((contextRegistry) =>
        (this.lazy
          ? this.lazyRegistry$(reference, contextRegistry)
          : of<TemplateRegistry | null>(null)
        ).pipe(
          switchMap((loadedRegistry) => {
            const registry = loadedRegistry ?? contextRegistry;
            const found = getTemplate(
              registry,
              reference,
              loadedRegistry === null ? this.lazy : null,
            );
            const bodyRegistry = registry.forFile(templateRefFile(reference) ?? registry.fileId);
            return (isPromise(found) ? from(found) : of(found)).pipe(
              switchMap((template) => {
                const body = invokedTemplateBody<Expression>(
                  'expression',
                  template,
                  reference,
                  source,
                );
                return values$.pipe(
                  map(
                    (values) =>
                      templateUseNode({
                        kind: 'expression',
                        template,
                        body,
                        names,
                        values,
                        sources,
                        bodyRegistry,
                        contextRegistry,
                        from: source,
                      }) as Expression,
                  ),
                );
              }),
            );
          }),
        ),
      ),
      abortableShareReplay(),
    );
  }

  /** {@link lazyTemplateRegistry} for the frame resolver and root frame of `env.context`. */
  private lazyRegistry$(
    reference: string,
    registry: TemplateRegistry,
  ): Observable<TemplateRegistry | null> {
    const context = this.env.context;
    if (context.has(WorkflowRunContext)) {
      return throwError(() => new LazyTemplateInWorkflowRunError(reference));
    }
    return combineLatest([
      optionalContextValue$(FrameResolverContext, context),
      optionalContextValue$(RootFrameContext, context),
    ]).pipe(
      switchMap(([resolver, rootFrame]) => {
        const fileId = lazyTemplateFile(reference, registry, rootFrame);
        return this.loadsFor(resolver, fileId).pipe(
          map((outcome) => {
            if ('error' in outcome) {
              throw outcome.error;
            }
            const sources = outcome.resolution?.contextDocuments;
            return sources === undefined ? null : this.extendedRegistry(registry, sources);
          }),
        );
      }),
    );
  }

  private loadsFor(
    resolver: FrameResolver | undefined,
    fileId: string | null,
  ): Observable<LoadOutcome> {
    const loads = this.loads;
    if (loads !== null && loads.resolver === resolver && loads.fileId === fileId) {
      return loads.loads$;
    }
    const loads$ = templateFileLoads$(resolver, fileId);
    this.loads = { resolver, fileId, loads$ };
    return loads$;
  }

  private extendedRegistry(
    registry: TemplateRegistry,
    sources: readonly ContextDocument[],
  ): TemplateRegistry {
    const extended = this.extended;
    if (extended !== null && extended.registry === registry && extended.sources === sources) {
      return extended.extended;
    }
    const created = extendTemplateRegistry(registry, sources);
    this.extended = { registry, sources, extended: created };
    return created;
  }
}

/**
 * The normalized template reference of `input`.
 *
 * @throws TemplateParameterError when the reference names a template of another kind.
 */
function templateUseReference(input: TemplateUseInput, kind: 'block' | 'expression'): string {
  const reference = normalizeTemplateRef(typeof input === 'string' ? input : input.ref, kind);
  const { segment } = TEMPLATE_KINDS[kind];
  if (reference.includes('#/') && !reference.includes(`#/${segment}/`)) {
    throw new TemplateParameterError(`Expected a ${kind} template reference: ${reference}`);
  }
  return reference;
}

/** The latest values of the parameters `names`, in order. */
function parameterValues$(
  names: readonly string[],
  sources: Readonly<Record<string, Observable<unknown>>>,
): Observable<unknown[]> {
  return names.length ? combineLatest(names.map((name) => sources[name])) : of([]);
}

/**
 * The node of `template`.
 *
 * @throws TemplateParameterError when an expression template cannot be
 *   invoked as an expression, or as an operator when `from` is set.
 */
function invokedTemplateBody<U>(
  kind: 'block' | 'expression',
  template: TemplateValue,
  reference: string,
  from: Expression | undefined,
): U {
  const { type, value } = fromExternalVariant(template);
  const body = (type === 'reference' ? value : value.template) as U;
  if (kind === 'expression' && !invocable(body as Expression, from !== undefined)) {
    throw new TemplateParameterError(
      `Template "${reference}" cannot be invoked as ${from === undefined ? 'an expression' : 'an operator'}.`,
    );
  }
  return body;
}

/**
 * The node a template use renders: the template's node in an `extend` that
 * binds the parameters and the body's template registry, applied to `from`
 * when it is set. A parameter whose source is a `BehaviorSubject` is bound to
 * that subject, so the template can write through it.
 */
function templateUseNode<U extends Block | Expression>({
  kind,
  template,
  body,
  names,
  values,
  sources,
  bodyRegistry,
  contextRegistry,
  from,
}: TemplateUseNode<U>): Block | Expression {
  const { type, value } = fromExternalVariant(template);
  const supplied = Object.fromEntries(names.map((name, index) => [name, values[index]]));
  const resolved =
    type === 'reference'
      ? supplied
      : resolveTemplateParameters(
          value.parameters,
          supplied,
          kind === 'block' ? 'Block' : 'Expression',
        );
  const extend: ContextExtend = Object.fromEntries(
    Object.entries(resolved).map(([name, result]) => [
      name,
      sources[name] instanceof BehaviorSubject
        ? asExpression(sources[name])
        : { '@expr/literal': result },
    ]),
  );
  if (bodyRegistry !== contextRegistry) {
    extend[TEMPLATE_REGISTRY_KEY] = { '@expr/literal': bodyRegistry };
  }
  const node =
    Object.keys(extend).length === 0
      ? body
      : kind === 'block'
        ? block('@block/context', { extend, block: body as Block })
        : (expr('@expr/context', { extend, expression: body as Expression }) as Expression);
  return from === undefined ? node : applyOperator(node, from);
}

type LoadOutcome = { resolution: TemplateFilesResolution | null } | { error: unknown };

/** Registries extended with loaded template files, by parent registry and loaded files. */
const extendedRegistries = new WeakMap<
  TemplateRegistry,
  WeakMap<readonly ContextDocument[], TemplateRegistry>
>();

/**
 * The file a lazy use of `reference` loads: `null` when `registry` has the
 * template or the ref has no file.
 *
 * @throws LocalDependencyError when a shared root frame names a local file.
 */
function lazyTemplateFile(
  reference: string,
  registry: TemplateRegistry,
  rootFrame: RootFrame | undefined,
): string | null {
  const fileId = registry.has(reference) ? null : templateRefFile(reference);
  if (fileId !== null && rootFrame !== undefined && !rootFrame.local && isLocalPath(fileId)) {
    throw new LocalDependencyError(fileId, describeRootFrame(rootFrame));
  }
  return fileId;
}

/**
 * The template files of `fileId` loaded through `resolver`, loaded again when
 * one of them changes. Emits a `null` resolution when there is no file or the
 * resolver cannot load template files.
 */
function templateFileLoads$(
  resolver: FrameResolver | undefined,
  fileId: string | null,
): Observable<LoadOutcome> {
  const resolveTemplateFile = resolver?.resolveTemplateFile?.bind(resolver);
  if (fileId === null || resolver === undefined || resolveTemplateFile === undefined) {
    return of<LoadOutcome>({ resolution: null });
  }
  return defer(() => {
    // An overlay changes the merged document, so overlay paths are watched too.
    let loaded: ReadonlySet<string> = withOverlayPaths([fileId]);
    return resolver.fileChanges$.pipe(
      filter((paths) => sharesPath(loaded, paths)),
      startWith(undefined),
      switchMap(() =>
        from(resolveTemplateFile(fileId)).pipe(
          map((resolution): LoadOutcome => {
            loaded = withOverlayPaths([
              fileId,
              ...resolution.contextDocuments.map((source) => source.fileId),
            ]);
            return { resolution };
          }),
          catchError((error: unknown) => of<LoadOutcome>({ error })),
        ),
      ),
    );
  }).pipe(abortableShareReplay());
}

/**
 * Returns `registry` extended with the file of `reference` and the template
 * files that it references. Returns `null` when `registry` has the template,
 * the ref has no file, or the resolver cannot load template files. Suspends
 * while the files load and reloads them when one changes.
 *
 * Throws {@link LazyTemplateInWorkflowRunError} in a workflow run, and
 * {@link LocalDependencyError} when a shared root frame names a local file.
 */
function useLazyTemplateRegistry(
  reference: string,
  registry: TemplateRegistry,
  context: ReadableContext,
): TemplateRegistry | null {
  if (context.has(WorkflowRunContext)) {
    throw new LazyTemplateInWorkflowRunError(reference);
  }
  const [resolver, rootFrame] = useAsyncValue([
    useOptionalContext(FrameResolverContext),
    useOptionalContext(RootFrameContext),
  ]);
  const fileId = lazyTemplateFile(reference, registry, rootFrame);
  const outcome = useAsyncValue(
    useObservable(useMemo(() => templateFileLoads$(resolver, fileId), [resolver, fileId])),
  );
  if ('error' in outcome) {
    throw outcome.error;
  }
  const sources = outcome.resolution?.contextDocuments;
  if (sources === undefined) {
    return null;
  }
  let bySources = extendedRegistries.get(registry);
  if (bySources === undefined) {
    bySources = new WeakMap();
    extendedRegistries.set(registry, bySources);
  }
  let extended = bySources.get(sources);
  if (extended === undefined) {
    extended = extendTemplateRegistry(registry, sources);
    bySources.set(sources, extended);
  }
  return extended;
}

/** Whether `a` and `b` have a path in common. */
function sharesPath(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const path of a) {
    if (b.has(path)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the template registered for `reference`. When the registry has no
 * templates from the referenced file, throws {@link TemplateNotLoadedError}
 * for regular uses and lazy uses whose host cannot load template files.
 */
function getTemplate(
  registry: TemplateRegistry,
  reference: string,
  lazy: boolean | null,
): ReturnType<TemplateRegistry['get']> {
  try {
    return registry.get(reference);
  } catch (error) {
    const fileId = templateRefFile(reference);
    if (
      lazy !== null &&
      fileId !== null &&
      RegistryTypeNotRegisteredError.is(error) &&
      !registry.types().some((type) => type.startsWith(`${fileId}#`))
    ) {
      throw new TemplateNotLoadedError(reference, lazy);
    }
    throw error;
  }
}

export interface UseTemplate<T> {
  (input: TemplateUseInput, context?: ReadableContext, from?: Expression): Observable<T>;
}
