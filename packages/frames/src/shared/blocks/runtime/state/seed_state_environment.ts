import { constantSource } from '../expressions/expression_source.ts';
import type { Context } from '../context/context.ts';
import { StateEnvironmentContext, type StateEnvironment } from './state_environment.ts';

/**
 * Seed a {@link StateEnvironment} on an engine's root context, so the state
 * expressions (`@expr/url_state`, `@expr/local_state`) under it read from
 * `env` rather than the default browser media. Headless runs seed an in-memory
 * environment; the running app can rely on the unseeded browser default.
 */
export function seedStateEnvironment(rootContext: Context, env: StateEnvironment): void {
  rootContext.set(StateEnvironmentContext, constantSource(env));
}
