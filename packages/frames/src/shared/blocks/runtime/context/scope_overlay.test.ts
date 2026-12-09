import { assert, describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, firstValueFrom, of, switchAll } from 'rxjs';
import { Context, ContextSetComputedError } from './context.ts';
import { ScopeOverlay } from './scope_overlay.ts';

describe('ScopeOverlay', () => {
  test('override value takes precedence', async () => {
    const ctx = new Context();
    ctx.set('x', new BehaviorSubject(1));

    const overlay = new ScopeOverlay(ctx, new Map([['x', of(99)]]));

    const value = await firstValueFrom(overlay.get<number>('x').pipe(switchAll()));
    expect(value).toBe(99);
  });

  test('falls back to parent for non-overridden keys', async () => {
    const ctx = new Context();
    ctx.set('x', new BehaviorSubject(1));
    ctx.set('y', new BehaviorSubject('hello'));

    const overlay = new ScopeOverlay(ctx, new Map([['x', of(99)]]));

    const value = await firstValueFrom(overlay.get<string>('y').pipe(switchAll()));
    expect(value).toBe('hello');
  });

  test('createChild() delegates to parent', () => {
    const ctx = new Context();
    vi.spyOn(ctx, 'createChild');
    const overlay = new ScopeOverlay(ctx, new Map());
    expect(overlay.createChild()).toBeDefined();
    expect(ctx.createChild).toHaveBeenCalled();
  });

  test('children retain overlay values and support own-name ancestor reads', async () => {
    const parent = new Context();
    try {
      parent.set('x', of(1));
      parent.set('y', new BehaviorSubject(1));
      const overlay = new ScopeOverlay(parent, new Map([['x', of(2)]]));
      const child = overlay.createChild();
      assert(child instanceof Context);
      expect(child.resolveOwner('x')).toBeNull();
      expect(() => child.setBindingValue('x', 9)).toThrow(ContextSetComputedError);
      child.setBindingValue('y', 4);
      expect(await firstValueFrom(parent.get('y').pipe(switchAll()))).toBe(4);
      child.set('x', of(3));
      expect(await firstValueFrom(child.get('x').pipe(switchAll()))).toBe(3);
      expect(await firstValueFrom(child.getFromAncestors('x').pipe(switchAll()))).toBe(2);
      expect(child.hasInAncestors('x')).toBe(true);
      const dispose = vi.spyOn(child, 'dispose');
      parent.dispose();
      expect(dispose).toHaveBeenCalled();
    } finally {
      parent.dispose();
    }
  });

  test('has() returns true for local overrides', () => {
    const ctx = new Context();
    const overlay = new ScopeOverlay(ctx, new Map([['x', of(1)]]));
    expect(overlay.has('x')).toBe(true);
  });

  test('has() delegates to parent for non-overridden keys', () => {
    const ctx = new Context();
    ctx.set('y', new BehaviorSubject('hello'));
    const overlay = new ScopeOverlay(ctx, new Map([['x', of(1)]]));
    expect(overlay.has('y')).toBe(true);
  });

  test('has() returns false for unknown keys', () => {
    const ctx = new Context();
    const overlay = new ScopeOverlay(ctx, new Map([['x', of(1)]]));
    expect(overlay.has('missing')).toBe(false);
  });
});
