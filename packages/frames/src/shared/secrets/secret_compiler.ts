import { first, map } from 'rxjs';
import { SecretHandle } from '@noemata/secrets/shared/secret_handle.ts';
import { ExpressionInstance } from '../blocks/runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../blocks/runtime/expressions/switched_output.ts';
import { triggerContextValue$ } from '../effects/trigger_context_value.ts';

/** Create an unresolved reference within a triggered invocation without reading credentials. */
class SecretExpression extends ExpressionInstance<string, SecretHandle> {
  readonly output$ = new SwitchedOutput<SecretHandle>(this.env.owner);
  private path: string | null = null;

  next(path: string): void {
    if (path === this.path) {
      return;
    }
    this.path = path;
    const handle = new SecretHandle(path);
    this.output$.next(
      triggerContextValue$('@expr/secret', this.env.context).pipe(
        first(),
        map((trigger) => {
          trigger.signal.throwIfAborted();
          return handle;
        }),
      ),
    );
  }

  dispose(): void {
    this.output$.complete();
  }
}

export { SecretExpression as secretCompiler };
