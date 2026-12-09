import { Subject, map, switchAll, type Observable } from 'rxjs';
import type { ExprUseInput } from '@noemata/frames-schema/blocks/nodes/expressions/use/use_schema.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { TemplateUseInput } from '@noemata/frames-schema/templates/use_template_input_schema.ts';
import { ExpressionTemplateUse } from '../../../../templates/use_template.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { LatestValue } from '../../../util/latest_value.ts';
import { slotBinding$ } from '../../../util/slot_binding.ts';

/**
 * Returns the instance class of an expression template use; a `lazy` use
 * loads a missing template file through the frame resolver.
 *
 * The body the template renders is evaluated in one slot, so a parameter
 * change that renders the body again keeps the body's instance. `output$` is
 * the body's `Subject` when it has one, so controls can write through it, and
 * a stream of the body's values that follows parameter updates otherwise.
 *
 * `next` throws a `BlockSuspendSignal` until the template has rendered a body,
 * and the errors of the template, its parameters, and the body. This is the
 * documented exception to the rule that instances do not suspend: the
 * `Subject` of a body is only known once the template has loaded.
 */
function createUseExpression(lazy: boolean): ExpressionInstanceClass<ExprUseInput, unknown> {
  return class UseExpression extends ExpressionInstance<ExprUseInput, unknown> {
    private readonly source: ExpressionSlot<unknown>;
    private readonly template: ExpressionTemplateUse;
    private readonly body: ExpressionSlot<unknown>;
    /** The output of each body the template renders. */
    private readonly compiled: Observable<Observable<unknown>>;
    private readonly values: Observable<unknown>;
    private readonly latest = new LatestValue<Observable<unknown>>(null);
    private current: Observable<unknown>;
    private input: ExprUseInput | null = null;
    /** The `@expr/raw` of {@link source} the template is applied to; `undefined` without a source. */
    private from: Expression | undefined = undefined;

    constructor(env: ExpressionEnvironment) {
      super(env);
      this.source = new ExpressionSlot<unknown>(env);
      this.template = new ExpressionTemplateUse(env, { lazy });
      this.body = new ExpressionSlot<unknown>(env);
      this.compiled = this.template.node$.pipe(
        map((body) => {
          this.body.set(body);
          return slotBinding$(this.body);
        }),
        abortableShareReplay(),
      );
      this.values = this.compiled.pipe(switchAll(), abortableShareReplay());
      this.current = this.values;
    }

    get output$(): Observable<unknown> {
      return this.current;
    }

    next(props: ExprUseInput): void {
      if (props === this.input) {
        return;
      }
      const source = Array.isArray(props)
        ? props[0]
        : typeof props === 'object' && 'from' in props
          ? props.from
          : null;
      if (source === null) {
        this.from = undefined;
      } else {
        this.source.set(source);
        this.from ??= { '@expr/raw': this.source.output$ } as Expression;
      }
      const call: TemplateUseInput = Array.isArray(props)
        ? props[1]
        : typeof props === 'object' && 'from' in props
          ? { ref: props.ref, params: props.params }
          : props;
      this.template.update(call, this.from);
      this.latest.observe(this.compiled);
      const current = this.latest.read();
      // Controls write through subjects; read-only consumers keep a stream across parameter updates.
      this.current = current instanceof Subject ? current : this.values;
      this.input = props;
    }

    dispose(): void {
      this.latest.dispose();
      this.template.dispose();
      this.body.dispose();
      this.source.dispose();
    }
  };
}

/** `@expr/use_lazy`: an expression template use that loads a missing template file. */
export const useLazyCompiler = createUseExpression(true);

/** `@expr/use`: an expression template use. */
export default createUseExpression(false);
