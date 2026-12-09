import type { ExpressionInstanceClass } from '../blocks/runtime/expressions/expression_instance.ts';
import type { Registry } from '../blocks/runtime/registry.ts';

/**
 * Register effects and unresolved secret references into
 * a trigger host's expression registry. The registry half of the effect
 * containment guarantee runs through here: only trigger hosts call it — the
 * workflow executor's registries today, a UI-action runner later — so the
 * standard frame registries reject these ids with
 * `RegistryTypeNotRegisteredError` before any effect code loads.
 */
export function registerEffectCompilers(compiler: Registry<ExpressionInstanceClass>): void {
  compiler.register('@expr/secret', () =>
    import('../secrets/secret_compiler.ts').then((m) => () => m.secretCompiler),
  );
  compiler.register('@expr/http', () =>
    import('./http_compiler.ts').then((m) => () => m.httpCompiler),
  );
  compiler.register('@expr/assert', () =>
    import('./assert_compiler.ts').then((m) => () => m.assertCompiler),
  );
  compiler.register('@expr/log', () => import('./log_compiler.ts').then((m) => () => m.default));
  compiler.register('@expr/emit', () => import('./emit_compiler.ts').then((m) => () => m.default));
  compiler.register('@expr/connect', () =>
    import('./connect_compiler.ts').then((m) => () => m.connectCompiler),
  );
  compiler.register('@expr/agent_session', () =>
    import('./agent_session_compiler.ts').then((m) => () => m.agentSessionCompiler),
  );
}
