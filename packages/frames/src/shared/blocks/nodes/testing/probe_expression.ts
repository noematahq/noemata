import { concat, defer, NEVER, of } from 'rxjs';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../runtime/expressions/switched_output.ts';
import type { Registry } from '../../runtime/registry.ts';

/** What the instances of `@expr/probe` did, counted per input. */
export interface ProbeLog {
  /** Instances created, by the input of their first `next`. */
  created: Record<string, number>;
  /** Subscriptions of an instance's source, by input. */
  subscribed: Record<string, number>;
}

/**
 * Registers `@expr/probe` in `registry`. An instance emits its input and does
 * not complete. The returned log counts instances and source subscriptions
 * by input, so tests can check whether an unchanged child was recreated or
 * resubscribed.
 */
export async function registerProbeExpression(
  registry: Registry<ExpressionInstanceClass>,
): Promise<ProbeLog> {
  const log: ProbeLog = { created: {}, subscribed: {} };
  class ProbeExpression extends ExpressionInstance<unknown, unknown> {
    readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
    private name: string | null = null;

    next(input: unknown): void {
      const name = String(input);
      if (name === this.name) {
        return;
      }
      if (this.name === null) {
        log.created[name] = (log.created[name] ?? 0) + 1;
      }
      this.name = name;
      this.output$.next(
        defer(() => {
          log.subscribed[name] = (log.subscribed[name] ?? 0) + 1;
          return concat(of(input), NEVER);
        }),
      );
    }

    dispose(): void {
      this.output$.complete();
    }
  }
  registry.registerValue('@expr/probe', ProbeExpression);
  await registry.get('@expr/probe');
  return log;
}
