import { Subscription } from 'rxjs';
import { expect, test } from 'vitest';

// `patches/rxjs@7.8.2.patch` clears these arrays on unsubscribe. V8 can
// allocate them in old space, where their elements remain reachable until
// the arrays are collected.

test('unsubscribe empties the finalizer array it ran', () => {
  const subscription = new Subscription();
  const ran: string[] = [];
  subscription.add(() => ran.push('teardown'));
  subscription.add(new Subscription(() => ran.push('child')));
  const finalizers: unknown = Reflect.get(subscription, '_finalizers');

  subscription.unsubscribe();

  expect({ ran, finalizers }).toEqual({ ran: ['teardown', 'child'], finalizers: [] });
});

test('unsubscribe empties the parent array of a subscription with several parents', () => {
  const child = new Subscription();
  const first = new Subscription();
  const second = new Subscription();
  first.add(child);
  second.add(child);
  const parents: unknown = Reflect.get(child, '_parentage');

  child.unsubscribe();

  expect({
    parents,
    firstFinalizers: Reflect.get(first, '_finalizers'),
    secondFinalizers: Reflect.get(second, '_finalizers'),
  }).toEqual({ parents: [], firstFinalizers: [], secondFinalizers: [] });
});
