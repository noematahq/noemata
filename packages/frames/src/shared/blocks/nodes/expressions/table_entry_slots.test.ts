import { describe, expect, test } from 'vitest';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { createInstanceEnv } from '../testing/create_instance_env.ts';
import { registerProbeExpression } from '../testing/probe_expression.ts';
import type { EntryValues } from './table_entry_slots.ts';
import { TableEntrySlots } from './table_entry_slots.ts';

function probeOf(entry: string, from: Expression, name: string): AbstractExpression {
  return { '@expr/probe': `${name}=${entry}` };
}

describe('TableEntrySlots', () => {
  test('an unchanged entry keeps its instance and subscription', async () => {
    const { env, registry } = await createInstanceEnv(['@expr/literal']);
    const log = await registerProbeExpression(registry);
    const slots = new TableEntrySlots<string>(env, probeOf);
    const from = { '@expr/literal': 'source' };
    slots.set(from, { x: 'a', y: 'b' });
    const received: EntryValues[] = [];
    const subscription = slots.entries$.subscribe((value) => received.push(value));
    slots.set(from, { x: 'a', y: 'c' });

    expect({ received, ...log }).toEqual({
      received: [
        { names: ['x', 'y'], values: ['x=a', 'y=b'] },
        { names: ['x', 'y'], values: ['x=a', 'y=c'] },
      ],
      created: { 'x=a': 1, 'y=b': 1, 'y=c': 1 },
      subscribed: { 'x=a': 1, 'y=b': 1, 'y=c': 1 },
    });
    subscription.unsubscribe();
    slots.dispose();
  });

  test('a changed source promotes every entry again', async () => {
    const { env, registry } = await createInstanceEnv(['@expr/literal']);
    const log = await registerProbeExpression(registry);
    const promoted: string[] = [];
    const slots = new TableEntrySlots<string>(env, (entry, from, name) => {
      promoted.push(name);
      return probeOf(entry, from, name);
    });
    slots.set({ '@expr/literal': 'one' }, { x: 'a' });
    slots.set({ '@expr/literal': 'two' }, { x: 'a' });

    expect({ promoted, created: log.created }).toEqual({
      promoted: ['x', 'x'],
      created: { 'x=a': 2 },
    });
    slots.dispose();
  });
});
