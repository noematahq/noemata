import { vi, type Mock } from 'vitest';
import { BlockRuntimeZone } from '../zone/zone.ts';
import { Context } from '../context/context.ts';
import { Hooks } from './hooks.ts';

export interface TestHooksRuntime {
  hooks: Hooks;
  zone: BlockRuntimeZone;
  context: Context;
  onInvalidate: Mock;
  onSettle: Mock;
}

export function createTestHooks(options?: { context?: Context }): TestHooksRuntime {
  const onInvalidate = vi.fn();
  const onSettle = vi.fn();
  const zone = new BlockRuntimeZone({ parent: null, onSettle, onInvalidate });
  const context = options?.context ?? new Context();
  const hooks = new Hooks({ id: '$test', zone, context });
  return { hooks, zone, context, onInvalidate, onSettle };
}
